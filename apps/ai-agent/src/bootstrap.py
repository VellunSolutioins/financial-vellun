"""Ciclo de vida do pipeline de mensageria.

Um único objeto (``pipeline``) monta e desmonta publisher, consumers e worker de
agrupamento. É usado tanto pelo ``lifespan`` da API quanto pelo entrypoint
``python -m src.worker``.

Shutdown gracioso, nesta ordem:

1. o worker de agrupamento para de consolidar novos grupos;
2. os consumers param de receber, aguardam o que está em voo e devolvem
   (``nack requeue``) o que não terminou dentro de ``SHUTDOWN_DRAIN_SECONDS``;
3. conexões HTTP, Redis e broker são fechadas.

Nenhuma mensagem já confirmada pelo broker se perde num deploy.
"""

from __future__ import annotations

import logging

from .config import settings
from .grouping import GroupFlusherWorker, get_group_store
from .messaging.base import (
    ROUTE_ACCOUNT_EVENTS,
    ROUTE_INBOUND,
    ROUTE_OUTBOUND,
    ROUTE_PROCESSING,
    MessageConsumer,
    MessagePublisher,
)
from .messaging.factory import create_consumer, create_publisher

logger = logging.getLogger(__name__)


class Pipeline:
    def __init__(self) -> None:
        self.publisher: MessagePublisher | None = None
        self.flusher: GroupFlusherWorker | None = None
        self._broker_consumers: list[MessageConsumer] = []
        self._dlq_consumers: list[MessageConsumer] = []
        self._consumers_running = False

    # ── Inicialização ───────────────────────────────────────────────────────
    async def start_publisher(self) -> None:
        """Conecta ao broker e declara a topologia (idempotente)."""
        if self.publisher is not None:
            return
        publisher = create_publisher()
        await publisher.start()
        self.publisher = publisher
        # O despachante de saída precisa do publisher para enfileirar respostas.
        # Ligado aqui, e não no `start_consumers`, porque o processo que só
        # publica (webhook com RUN_CONSUMERS_IN_API=false) também responde ao
        # usuário — avisos de número não vinculado, por exemplo.
        from .services.outbound import outbound_dispatcher

        outbound_dispatcher.bind(publisher)
        logger.info("Publisher de mensageria pronto")

    async def start_consumers(self) -> None:
        """Sobe os dois consumers e o worker de agrupamento."""
        if self._consumers_running:
            return
        await self.start_publisher()
        assert self.publisher is not None

        from .consumers import (
            AccountEventMessageConsumer,
            InboundMessageConsumer,
            MessageProcessingConsumer,
            OutboundMessageConsumer,
        )

        inbound = InboundMessageConsumer(self.publisher)
        processing = MessageProcessingConsumer()

        inbound_consumer = create_consumer(settings.rabbitmq_inbound_queue, ROUTE_INBOUND)
        await inbound_consumer.start(inbound.handle)

        processing_consumer = create_consumer(
            settings.rabbitmq_processing_queue, ROUTE_PROCESSING
        )
        await processing_consumer.start(processing.handle)

        self._broker_consumers = [inbound_consumer, processing_consumer]

        # A fila de saída é consumida mesmo com OUTBOUND_DELIVERY=direct: no
        # rollback, o que já está enfileirado precisa continuar sendo entregue.
        outbound = OutboundMessageConsumer()
        outbound_consumer = create_consumer(settings.rabbitmq_outbound_queue, ROUTE_OUTBOUND)
        await outbound_consumer.start(outbound.handle)
        self._broker_consumers.append(outbound_consumer)

        # Eventos da conta (ex.: decisão do nome de exibição) para o painel de
        # operações. A DLQ desta fila não entra no catálogo de falhas: o
        # catálogo grava pela mesma API que este consumer não alcançou.
        account_events = AccountEventMessageConsumer()
        account_events_consumer = create_consumer(
            settings.rabbitmq_account_events_queue, ROUTE_ACCOUNT_EVENTS
        )
        await account_events_consumer.start(account_events.handle)
        self._broker_consumers.append(account_events_consumer)

        self.flusher = GroupFlusherWorker(get_group_store(), self.publisher)
        self.flusher.start()

        await self._start_dlq_catalog()

        self._consumers_running = True
        logger.info("Consumers do pipeline WhatsApp iniciados")

    async def _start_dlq_catalog(self) -> None:
        """Sobe os consumers que drenam as DLQs para o catálogo de falhas.

        Só no driver RabbitMQ: o dublê em memória não tem filas de DLQ
        consumíveis, e nos testes o catálogo é exercitado direto pelo handler.

        Falha aqui **não** derruba o pipeline. Ficar sem catálogo é ruim — o
        painel de operações fica cego — mas é muito melhor que parar de processar
        mensagem de cliente por causa da camada de observação. A DLQ acumula e o
        alerta de profundidade avisa.
        """
        if not settings.run_dlq_catalog_consumer:
            logger.info("Consumer do catálogo de falhas desabilitado por configuração")
            return
        from .consumers import DlqCatalogMessageConsumer
        from .messaging.factory import create_dlq_consumer
        from .messaging.names import dlq_queue, dlq_routing_key

        filas = (
            (settings.rabbitmq_inbound_queue, ROUTE_INBOUND),
            (settings.rabbitmq_processing_queue, ROUTE_PROCESSING),
            (settings.rabbitmq_outbound_queue, ROUTE_OUTBOUND),
        )

        try:
            for fila, routing_key in filas:
                nome = dlq_queue(fila)
                dlq_rk = dlq_routing_key(routing_key)
                consumer = create_dlq_consumer(nome, dlq_rk)
                if consumer is None:
                    continue

                handler = DlqCatalogMessageConsumer(nome, dlq_rk)
                await consumer.start(handler.handle)
                self._dlq_consumers.append(consumer)
            logger.info("Catálogo de falhas drenando %d DLQ(s)", len(self._dlq_consumers))
        except Exception:  # noqa: BLE001 - observabilidade não derruba o pipeline
            logger.exception("Não foi possível iniciar o catálogo de falhas; DLQs vão acumular")

    # ── Encerramento ────────────────────────────────────────────────────────
    async def stop(self) -> None:
        if self.flusher is not None:
            await self.flusher.stop()
            self.flusher = None

        for consumer in self._broker_consumers:
            await consumer.stop(drain_timeout=settings.shutdown_drain_seconds)
        self._broker_consumers = []

        for consumer in self._dlq_consumers:
            await consumer.stop(drain_timeout=settings.shutdown_drain_seconds)
        self._dlq_consumers = []
        self._consumers_running = False

        if self.publisher is not None:
            from .services.outbound import outbound_dispatcher

            outbound_dispatcher.bind(None)
            await self.publisher.stop()
            self.publisher = None

        from .services.api_client import api_client
        from .services.messenger import messenger
        from .services.redis_client import redis_provider
        from .services.whatsapp_media import whatsapp_media

        await api_client.aclose()
        await whatsapp_media.aclose()
        # O pool do messenger de produção nunca era fechado: a cada ciclo de
        # lifespan (reload em dev, testes em sequência) sobrava um pool com
        # conexões abertas para a Graph API.
        await messenger.aclose()
        await redis_provider.close()
        logger.info("Pipeline encerrado")

    # ── Saúde ───────────────────────────────────────────────────────────────
    def require_publisher(self) -> MessagePublisher:
        """Publisher pronto, ou erro — o webhook traduz isso em ``503``."""
        if self.publisher is None:
            raise RuntimeError("publisher de mensageria não inicializado")
        return self.publisher

    async def readiness(self) -> tuple[bool, dict]:
        """Readiness: só está pronto se puder publicar (e consumir, quando aplicável)."""
        can_publish = self.publisher is not None and await self.publisher.healthy()

        consumers_ok = True
        flusher_ok = True
        if self._consumers_running:
            for consumer in self._broker_consumers:
                consumers_ok = consumers_ok and await consumer.healthy()
            # Sem o flusher, texto é ackado na entrada e fica parado no Redis:
            # nenhuma fila cresce e nenhuma DLQ acende. Só o readiness enxerga.
            flusher_ok = self.flusher is not None and self.flusher.is_running()

        redis_ok = True
        if _uses_redis():
            from .services.redis_client import redis_provider

            redis_ok = await redis_provider.ping()

        details = {
            "broker": "up" if can_publish else "down",
            "consumers": ("up" if consumers_ok else "down")
            if self._consumers_running
            else "disabled",
            "flusher": ("up" if flusher_ok else "down")
            if self._consumers_running
            else "disabled",
            "redis": ("up" if redis_ok else "down") if _uses_redis() else "disabled",
        }
        return (can_publish and consumers_ok and flusher_ok and redis_ok), details


def log_runtime_config() -> None:
    """Declara no log, uma vez na subida, a configuração que decide o fluxo.

    Sem isto, nada nos logs dizia que o agente estava respondendo só no log
    (``WHATSAPP_PROVIDER=log``) ou falando com a API errada: o webhook devolvia
    ``202`` e o resto do pipeline era invisível. Nenhum segredo sai daqui —
    apenas se está configurado.
    """
    from .services.messenger import messenger

    logger.info(
        "Configuração efetiva: environment=%s pipeline=%s broker=%s "
        "run_consumers_in_api=%s outbound_delivery=%s group_store=%s main_api_url=%s llm_provider=%s "
        "openai_key=%s messenger=%s whatsapp_phone_number_id=%s webhook_secret=%s",
        settings.environment,
        settings.message_pipeline,
        settings.message_broker,
        settings.run_consumers_in_api,
        "queue" if settings.is_queued_outbound else "direct",
        settings.group_store_backend,
        settings.main_api_url,
        settings.llm_provider,
        _configurado(settings.openai_api_key),
        type(messenger).__name__,
        _configurado(settings.whatsapp_phone_number_id),
        _configurado(settings.whatsapp_webhook_secret),
    )


def _configurado(value: str | None) -> str:
    return "set" if value else "missing"


def _uses_redis() -> bool:
    return (settings.group_store_backend or "redis").strip().lower() != "memory"


pipeline = Pipeline()
