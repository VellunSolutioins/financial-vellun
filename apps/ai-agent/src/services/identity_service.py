"""Identidade do usuário para ler comprovantes (plano 021).

Nomes e documentos vêm de ``GET /internal/users/:id/identity`` e só servem ao
``receipt_interpreter``, que compara com pagador e recebedor. Nunca vão para o
modelo de visão, para o job publicado, para o Redis nem para o log.

Falhar aqui não impede a leitura: sem identidade, o interpretador usa o que o
próprio comprovante diz ("enviado", "recebido") e pergunta quando não souber.
"""

from __future__ import annotations

import logging

from .api_client import api_client
from .metrics import metrics
from .receipt_interpreter import Identity

logger = logging.getLogger(__name__)


class IdentityService:
    async def for_user(self, user_id: str) -> Identity:
        try:
            response = await api_client.get(f"/internal/users/{user_id}/identity")
        except Exception as exc:  # noqa: BLE001 — sem identidade, a leitura segue
            metrics.incr("receipt_identity_unavailable")
            logger.warning("Identidade indisponível (%s)", type(exc).__name__)
            return Identity()
        if response.status_code != 200:
            metrics.incr("receipt_identity_unavailable")
            logger.warning("Identidade indisponível (HTTP %s)", response.status_code)
            return Identity()
        return Identity.from_api(response.json())


identity_service = IdentityService()
