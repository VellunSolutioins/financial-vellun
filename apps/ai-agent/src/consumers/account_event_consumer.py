"""Consumer de ``whatsapp.account_events.v1``: grava o evento no painel de operações.

O webhook publica cada ``change`` que não é mensagem (decisão do nome de
exibição, qualidade do número...). Aqui ele é gravado pela API em
``ops_whatsapp_account_events`` e só então ackado — **grava antes de ackar**,
como o catálogo de falhas: com a API fora, o handler levanta, a política do
broker reagenda com backoff e nada se perde.

Contrato inválido é falha permanente (vai para a DLQ): nenhuma tentativa futura
o faria validar.
"""

from __future__ import annotations

import logging

from pydantic import ValidationError

from ..messaging.base import BrokerMessage, PermanentError, TransientError
from ..messaging.contracts import WhatsappAccountEventV1
from ..observability.logging import log_context
from ..services.account_event_catalog import AccountEventCatalog, account_event_catalog
from ..services.metrics import metrics

logger = logging.getLogger(__name__)


class AccountEventMessageConsumer:
    def __init__(self, catalog: AccountEventCatalog | None = None) -> None:
        self._catalog = catalog or account_event_catalog

    async def handle(self, broker_message: BrokerMessage) -> None:
        try:
            event = WhatsappAccountEventV1.model_validate_json(broker_message.body)
        except ValidationError as exc:
            metrics.incr("account_event_invalid")
            raise PermanentError(
                f"Evento da conta com contrato inválido ({exc.error_count()} erro(s))"
            ) from exc

        with log_context(correlation_id=event.correlation_id):
            gravado = await self._catalog.record(event)

            if gravado is None:
                metrics.incr("account_event_record_failed")
                raise TransientError("API principal indisponível ao gravar o evento da conta")

            if gravado.get("duplicate"):
                metrics.incr("account_event_duplicated")
                logger.info("Evento da conta já estava gravado; ackando sem duplicar")
                return

            metrics.incr("account_event_recorded")
            logger.info("Evento da conta gravado no painel (field=%s)", event.field)
