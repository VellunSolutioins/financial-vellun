"""Consumer de processamento: idempotência, ordenação e concorrência.

Cobre os casos obrigatórios:

8.  reenvio não cria uma segunda transação;
13. telefones diferentes são processados em paralelo;
14. mensagens do mesmo telefone não são processadas fora de ordem;
16. timeout depois da criação da transação não gera duplicidade;
19. conta ou categoria de outro usuário continua sendo rejeitada;
20. usuário sem assinatura não chama LLM nem cria lançamento.
"""

from __future__ import annotations

import asyncio

import pytest

from src.consumers import MessageProcessingConsumer
from src.consumers.processing_consumer import done_key, lock_key, reply_key
from src.messaging.base import ROUTE_PROCESSING, PermanentError, TransientError
from src.messaging.contracts import ProcessingJobV1, derive_job_id
from src.schemas.financial_intent import FinancialIntent, IntentType, TransactionTypeEnum
from src.services.distributed_state import get_state_store

PHONE = "+5541999999999"


class Recorder:
    def __init__(self) -> None:
        self.calls: list[str] = []
        self.sent: list[str] = []
        self.created: dict[str, dict] = {}
        self.extractions: dict[str, str] = {}
        self.extraction_payloads: list[dict] = []
        self.extraction_refs: list[tuple[str | None, str | None]] = []
        self.extraction_duplicates = 0
        self.llm_calls = 0
        self.linked: list[str | None] = []


def make_job(text: str = "gastei 47,50 no mercado", **kwargs) -> ProcessingJobV1:
    source_ids = kwargs.pop("source_message_ids", ["ai-1"])
    return ProcessingJobV1(
        job_id=derive_job_id(
            phone=kwargs.get("phone", PHONE),
            source_message_ids=source_ids,
            provider_message_ids=[],
        ),
        phone=kwargs.pop("phone", PHONE),
        combined_message=text,
        source_message_ids=source_ids,
        **kwargs,
    )


@pytest.fixture
def env(monkeypatch):
    """Substitui as dependências externas do MessageProcessor."""
    import src.services.message_processor as mp

    rec = Recorder()

    class FakeContact:
        async def find_by_phone(self, phone):
            rec.calls.append("contact")
            return {"userId": "u1", "profileType": "personal"}

    class FakeGate:
        allowed = True
        message: str | None = None

        async def evaluate(self, user_id):
            rec.calls.append("gate")
            return self.allowed, self.message

    class FakeClassifier:
        async def classify(self, message, context):
            rec.calls.append("classify")
            rec.llm_calls += 1
            return FinancialIntent(
                intent=IntentType.create_transaction,
                transaction_type=TransactionTypeEnum.expense,
                amount=47.5,
                description="mercado",
                category_name="Mercado",
                transaction_date="2026-09-05",
                confidence=0.95,
                needs_confirmation=False,
            )

        def classify_with_rules(self, message, context=None):
            return FinancialIntent(intent=IntentType.confirmation_reply, confidence=0.5)

    class FakeAudit:
        """Simula a idempotência real de `POST /internal/ai-events`."""

        async def log_extraction(self, **kwargs):
            rec.calls.append("log_extraction")
            rec.extraction_payloads.append(kwargs.get("extracted_payload"))
            rec.extraction_refs.append((kwargs.get("status"), kwargs.get("receipt_ref")))
            key = kwargs.get("idempotency_key")
            if key and key in rec.extractions:
                rec.extraction_duplicates += 1
                return rec.extractions[key]
            extraction_id = f"ext-{len(rec.extractions) + 1}"
            if key:
                rec.extractions[key] = extraction_id
            return extraction_id

        async def log_message(self, *args, **kwargs):
            return "outbound-1"

    class FakeTxCreator:
        """Simula a idempotência real da API: mesma chave, mesma transação."""

        fail_after_create = False

        async def pending_question(self, intent, user_id):
            return None

        async def create_from_intent(
            self, intent, user_id, raw, ai_extracted_transaction_id=None,
            idempotency_key=None, **kwargs
        ):
            rec.calls.append("create")
            rec.linked.append(ai_extracted_transaction_id)
            if idempotency_key and idempotency_key in rec.created:
                return {
                    "ok": True,
                    "message": "Lançamento criado!",
                    "transaction": {**rec.created[idempotency_key], "idempotent": True},
                }
            transaction = {"id": f"tx-{len(rec.created) + 1}", "amount": intent.amount}
            if idempotency_key:
                rec.created[idempotency_key] = transaction
            if self.fail_after_create:
                # Timeout depois de a API já ter gravado o lançamento.
                raise TimeoutError("resposta perdida após a criação")
            return {"ok": True, "message": "Lançamento criado!", "transaction": transaction}

    class FakeMessenger:
        async def send(self, phone, text):
            rec.sent.append(text)

    async def fake_build_context(self, user_id, contact, phone):
        rec.calls.append("build_context")
        return {"categories": ["Mercado"], "accounts": ["Carteira"], "recent_messages": []}

    gate = FakeGate()
    creator = FakeTxCreator()
    monkeypatch.setattr(mp, "contact_service", FakeContact())
    monkeypatch.setattr(mp, "subscription_gate", gate)
    monkeypatch.setattr(mp, "intent_classifier", FakeClassifier())
    monkeypatch.setattr(mp, "audit_service", FakeAudit())
    monkeypatch.setattr(mp, "transaction_creator", creator)
    monkeypatch.setattr(mp, "messenger", FakeMessenger())
    monkeypatch.setattr(mp.MessageProcessor, "_build_context", fake_build_context)

    rec.gate = gate  # type: ignore[attr-defined]
    rec.creator = creator  # type: ignore[attr-defined]
    return rec


@pytest.fixture
def consumer(broker):
    instance = MessageProcessingConsumer()
    broker.register(ROUTE_PROCESSING, instance.handle)
    return instance


async def publish_job(broker, job: ProcessingJobV1) -> None:
    await broker.publish_body(
        ROUTE_PROCESSING, job.model_dump_json(by_alias=True).encode()
    )


# ── Caminho feliz ────────────────────────────────────────────────────────────
async def test_processa_job_e_cria_lancamento(broker, consumer, env):
    await publish_job(broker, make_job())
    await broker.drain()

    assert env.calls == ["contact", "gate", "build_context", "classify", "log_extraction", "create"]
    assert env.sent == ["Lançamento criado!"]
    assert len(broker.acked) == 1


async def test_lock_do_telefone_e_liberado_ao_final(broker, consumer, env):
    await publish_job(broker, make_job())
    await broker.drain()

    assert await get_state_store().exists(lock_key(PHONE)) is False


# ── Idempotência (casos 8 e 16) ──────────────────────────────────────────────
async def test_reentrega_do_mesmo_job_nao_cria_segunda_transacao(broker, consumer, env):
    job = make_job()
    await publish_job(broker, job)
    await publish_job(broker, job)
    await broker.drain()

    assert env.calls.count("create") == 1
    assert len(broker.acked) == 2
    assert await get_state_store().exists(done_key(job.job_id)) is True


async def test_timeout_apos_criacao_nao_duplica_lancamento(broker, consumer, env):
    """A criação teve êxito, mas a resposta se perdeu: o retry reusa a chave."""
    job = make_job()
    env.creator.fail_after_create = True

    await publish_job(broker, job)
    await broker._dispatch(broker.queues[ROUTE_PROCESSING].popleft(), consumer.handle)

    assert len(broker.retried) == 1
    assert len(env.created) == 1  # a transação existe no "banco"

    # O retry chega com o mesmo jobId; a API devolve a existente.
    env.creator.fail_after_create = False
    await broker.drain()

    assert len(env.created) == 1
    assert env.calls.count("create") == 2  # duas chamadas, um único lançamento


async def test_job_id_e_a_chave_de_idempotencia_enviada_a_api(broker, consumer, env):
    job = make_job()
    await publish_job(broker, job)
    await broker.drain()

    assert list(env.created.keys()) == [job.job_id]


# ── Ordenação e concorrência (casos 13 e 14) ─────────────────────────────────
async def test_telefones_diferentes_sao_processados_em_paralelo(broker, consumer, env):
    outro = "+5511888887777"
    ordem: list[str] = []

    import src.services.message_processor as mp

    original = mp.MessageProcessor.process_job

    async def slow(self, job):
        ordem.append(f"inicio:{job.phone}")
        await asyncio.sleep(0.02)
        ordem.append(f"fim:{job.phone}")
        return await original(self, job)

    mp.MessageProcessor.process_job = slow
    try:
        await asyncio.gather(
            consumer.handle(_broker_message(make_job(source_message_ids=["ai-1"]))),
            consumer.handle(
                _broker_message(make_job(phone=outro, source_message_ids=["ai-2"]))
            ),
        )
    finally:
        mp.MessageProcessor.process_job = original

    # Interleaved: nenhum telefone esperou o outro terminar.
    assert ordem[0].startswith("inicio")
    assert ordem[1].startswith("inicio")


async def test_mesmo_telefone_nao_processa_fora_de_ordem(broker, consumer, env):
    """O segundo job do mesmo telefone é adiado enquanto o primeiro roda."""
    store = get_state_store()
    # Simula o primeiro job ainda em processamento (lock tomado).
    token = await store.acquire(lock_key(PHONE), 60)
    assert token is not None

    await publish_job(broker, make_job(source_message_ids=["ai-2"]))
    await broker._dispatch(broker.queues[ROUTE_PROCESSING].popleft(), consumer.handle)

    # Nada foi processado e o job voltou para a fila sem consumir tentativa.
    assert env.calls == []
    assert len(broker.retried) == 1
    assert broker.retried[0].attempt == 0
    assert broker.retried[0].headers["x-defer-count"] == 1

    assert await store.release(lock_key(PHONE), token) is True
    await broker.drain()
    assert env.calls.count("create") == 1


async def test_adiamento_excessivo_deixa_de_ser_infinito(broker, consumer, env):
    """Um lock preso não pode adiar para sempre: vira falha e caminha para a DLQ."""
    from src.consumers.processing_consumer import MAX_DEFERS
    from src.messaging.base import BrokerMessage

    await get_state_store().acquire(lock_key(PHONE), 60)
    job = make_job()
    message = BrokerMessage(
        body=job.model_dump_json(by_alias=True).encode(),
        routing_key=ROUTE_PROCESSING,
        headers={"x-defer-count": MAX_DEFERS},
    )

    with pytest.raises(RuntimeError):
        await consumer.handle(message)


# ── Lock com dono ────────────────────────────────────────────────────────────
# `release` era um DELETE incondicional. Se o job passava do TTL, outro worker
# pegava o lock; quando o primeiro terminava, apagava o lock do segundo, e um
# terceiro podia entrar em paralelo — quebrando a ordem por telefone.


async def test_nao_libera_o_lock_que_ja_passou_a_outro_worker(
    broker, consumer, env, monkeypatch
):
    import src.services.message_processor as mp

    store = get_state_store()
    chave = lock_key(PHONE)
    outro: dict[str, str | None] = {}
    original = mp.MessageProcessor.process_job

    async def processamento_que_passa_do_ttl(self, job):
        # O TTL vence no meio do trabalho e outro worker adquire o lock.
        store.expire_lock_now(chave)
        outro["token"] = await store.acquire(chave, 60)
        await original(self, job)

    monkeypatch.setattr(mp.MessageProcessor, "process_job", processamento_que_passa_do_ttl)

    await publish_job(broker, make_job())
    await broker.drain()

    assert outro["token"] is not None
    # O lock do outro worker continua de pé: um terceiro não consegue entrar.
    assert await store.acquire(chave, 60) is None
    assert await store.release(chave, outro["token"]) is True


async def test_renova_o_lock_enquanto_o_job_roda(broker, consumer, env, monkeypatch):
    import src.services.message_processor as mp
    from src.config import settings

    # TTL de 3 s → renovação a cada 1 s. O job leva mais que um intervalo.
    monkeypatch.setattr(settings, "processing_lock_ttl_seconds", 3)
    store = get_state_store()
    renovacoes: list[str] = []
    extend_original = store.extend

    async def extend_espiao(key, token, ttl):
        renovacoes.append(key)
        return await extend_original(key, token, ttl)

    monkeypatch.setattr(store, "extend", extend_espiao)
    original = mp.MessageProcessor.process_job

    async def processamento_lento(self, job):
        await asyncio.sleep(1.3)
        await original(self, job)

    monkeypatch.setattr(mp.MessageProcessor, "process_job", processamento_lento)

    await publish_job(broker, make_job())
    await broker.drain()

    assert renovacoes == [lock_key(PHONE)]
    # Ao terminar, o lock é liberado de verdade — a renovação não o prende.
    token = await store.acquire(lock_key(PHONE), 60)
    assert token is not None


async def test_renovacao_para_quando_o_lock_foi_perdido(consumer, monkeypatch):
    from src.services.metrics import metrics

    store = get_state_store()
    chave = lock_key(PHONE)
    token = await store.acquire(chave, 60)
    store.expire_lock_now(chave)
    assert await store.acquire(chave, 60) is not None  # outro worker entrou

    perdas: list[str] = []
    monkeypatch.setattr(metrics, "incr", lambda nome, *a, **k: perdas.append(nome))
    monkeypatch.setattr(asyncio, "sleep", _sleep_instantaneo)

    # Não fica renovando para sempre um lock que já não é dele.
    await asyncio.wait_for(consumer._manter_lock(chave, token, 3), timeout=2)

    assert perdas == ["processing_lock_lost"]


_sleep_real = asyncio.sleep


async def _sleep_instantaneo(_segundos: float) -> None:
    await _sleep_real(0)


# ── Assinatura e validação (casos 19 e 20) ───────────────────────────────────
async def test_sem_assinatura_nao_chama_llm_nem_cria_lancamento(broker, consumer, env):
    env.gate.allowed = False
    env.gate.message = "Regularize sua assinatura para continuar."

    await publish_job(broker, make_job())
    await broker.drain()

    assert env.llm_calls == 0
    assert "create" not in env.calls
    assert env.sent == ["Regularize sua assinatura para continuar."]
    assert len(broker.acked) == 1


async def test_recusa_da_api_e_repassada_ao_usuario(broker, consumer, env, monkeypatch):
    """Conta/categoria de outro usuário: a API recusa e o usuário é avisado."""
    import src.services.message_processor as mp

    async def recusa(intent, user_id, raw, **kwargs):
        env.calls.append("create")
        return {
            "ok": False,
            "message": "Não consegui registrar o lançamento. Verifique os dados e tente de novo.",
        }

    async def sem_pergunta(intent, user_id):
        return None

    monkeypatch.setattr(
        mp,
        "transaction_creator",
        type(
            "Fake",
            (),
            {
                "create_from_intent": staticmethod(recusa),
                "pending_question": staticmethod(sem_pergunta),
            },
        )(),
    )

    await publish_job(broker, make_job())
    await broker.drain()

    assert env.sent == [
        "Não consegui registrar o lançamento. Verifique os dados e tente de novo."
    ]
    assert len(broker.acked) == 1


# ── Contrato ─────────────────────────────────────────────────────────────────
async def test_job_invalido_vai_para_a_dlq(broker, consumer, env):
    await broker.publish_body(ROUTE_PROCESSING, b'{"schemaVersion": 1, "phone": ""}')
    await broker.drain()

    assert len(broker.dlq) == 1
    assert broker.dlq[0].permanent is True
    assert env.calls == []


# ── Comprovante ──────────────────────────────────────────────────────────────
async def test_comprovante_usa_intent_pre_extraido_sem_chamar_llm(broker, consumer, env):
    intent = FinancialIntent(
        intent=IntentType.create_transaction,
        transaction_type=TransactionTypeEnum.expense,
        amount=99.9,
        description="Comprovante",
        confidence=0.9,
    )
    job = make_job(
        "comprovante (imagem)",
        pre_extracted_intent=intent.model_dump(mode="json"),
        force_confirm=True,
        confirm_question="Confirma o lançamento?",
    )

    await publish_job(broker, job)
    await broker.drain()

    assert env.llm_calls == 0
    assert "create" not in env.calls  # pediu confirmação, não criou
    assert env.sent == ["Confirma o lançamento?"]


async def test_segunda_foto_avisa_que_a_primeira_ficou_de_lado(broker, consumer, env):
    """Duas fotos seguidas: antes a segunda substituía a confirmação da
    primeira sem avisar, e o "sim" confirmava só a última (plano 021, Fase 0)."""

    def receipt_job(source: str, amount: float, description: str) -> ProcessingJobV1:
        intent = FinancialIntent(
            intent=IntentType.create_transaction,
            transaction_type=TransactionTypeEnum.expense,
            amount=amount,
            description=description,
            confidence=0.9,
        )
        return make_job(
            "comprovante (imagem)",
            source_message_ids=[source],
            pre_extracted_intent=intent.model_dump(mode="json"),
            force_confirm=True,
            confirm_question=f"Confirma {description}?",
        )

    await publish_job(broker, receipt_job("ai-1", 150.0, "Mercado"))
    await broker.drain()
    await publish_job(broker, receipt_job("ai-2", 80.0, "Farmácia"))
    await broker.drain()

    assert env.sent[0] == "Confirma Mercado?"
    assert env.sent[1].startswith("Deixei de lado o lançamento anterior de R$ 150,00 (Mercado)")
    assert env.sent[1].endswith("Confirma Farmácia?")
    assert "create" not in env.calls


def _pix_receipt_job(
    source: str = "ai-1", tx_type: TransactionTypeEnum = TransactionTypeEnum.expense
) -> ProcessingJobV1:
    intent = FinancialIntent(
        intent=IntentType.create_transaction,
        transaction_type=tx_type,
        amount=150.0,
        description="Joao Teste",
        category_name="Mercado",
        transaction_date="2026-11-28",
        confidence=0.9,
    )
    return make_job(
        "comprovante (imagem)",
        source_message_ids=[source],
        pre_extracted_intent=intent.model_dump(mode="json"),
        force_confirm=True,
        confirm_question="Li um Pix para *Joao Teste*: despesa de R$ 150,00. Confirma?",
        receipt_ref="id:E123456789",
    )


async def test_nao_foi_recebido_corrige_o_sentido_e_pergunta_de_novo(broker, consumer, env):
    """Plano 021, Fase 3: antes, "não, foi recebido" cancelava o lançamento."""
    await publish_job(broker, _pix_receipt_job())
    await broker.drain()
    await publish_job(broker, make_job("não, foi recebido", source_message_ids=["ai-2"]))
    await broker.drain()

    assert env.sent[1] == (
        "Corrigi: receita de R$ 150,00 em 28/11/2026 (Joao Teste). "
        "Confirma o lançamento? (sim/não)"
    )
    assert "create" not in env.calls

    await publish_job(broker, make_job("sim", source_message_ids=["ai-3"]))
    await broker.drain()

    assert "create" in env.calls
    # A referência do comprovante chega à extração confirmada, que a API usa
    # para avisar quando ele vier de novo.
    assert ("confirmed", "id:E123456789") in env.extraction_refs


async def _reply(broker, text: str, source: str) -> None:
    await publish_job(broker, make_job(text, source_message_ids=[source]))
    await broker.drain()


@pytest.mark.parametrize("reply", ["não, já lancei ontem", "não, é o mesmo pagamento"])
async def test_nao_que_so_cita_algo_cancela(broker, consumer, env, reply):
    """Revisão: um "não" com data ou palavra solta virava correção."""
    await publish_job(broker, _pix_receipt_job())
    await broker.drain()
    await _reply(broker, reply, "ai-2")

    assert env.sent[1] == "Ok, cancelei. Nada foi registrado."
    assert "create" not in env.calls


async def test_sim_com_palavra_ambigua_nao_inverte_o_sentido(broker, consumer, env):
    """Revisão: "sim, é o pagamento do João" num Pix recebido gravava despesa."""
    await publish_job(broker, _pix_receipt_job(tx_type=TransactionTypeEnum.income))
    await broker.drain()
    await _reply(broker, "sim, é o pagamento do João", "ai-2")

    assert "create" in env.calls
    assert env.extraction_payloads[-1]["transaction_type"] == "income"


async def test_sim_que_muda_o_sentido_mostra_antes_de_gravar(broker, consumer, env):
    await publish_job(broker, _pix_receipt_job())
    await broker.drain()
    await _reply(broker, "sim, mas é receita", "ai-2")

    assert env.sent[1].startswith("Corrigi: receita de R$ 150,00")
    assert "create" not in env.calls


async def test_lancamento_novo_no_meio_da_pergunta_nao_herda_o_comprovante(
    broker, consumer, env
):
    """Revisão: o comprovante de origem ia parar no lançamento que o substituiu."""
    from src.services.confirmation_rules import FIELD_CATEGORY, Question

    asked: list[bool] = []

    async def asks_category_once(intent, user_id):
        if asked:
            return None
        asked.append(True)
        return Question(FIELD_CATEGORY, "Em qual categoria?")

    env.creator.pending_question = asks_category_once  # type: ignore[attr-defined]

    await publish_job(broker, _pix_receipt_job())
    await broker.drain()
    await _reply(broker, "sim", "ai-2")  # pergunta a categoria, ainda com o comprovante
    assert env.sent[1] == "Em qual categoria?"

    await _reply(broker, "gastei 47,50 no mercado", "ai-3")  # outro lançamento

    assert "create" in env.calls
    assert env.extraction_refs[-1] == ("confirmed", None)


async def test_retry_do_mesmo_comprovante_nao_avisa_que_deixou_de_lado(broker, consumer, env):
    """Revisão: o retry do job descartava a própria pergunta com aviso."""
    await publish_job(broker, _pix_receipt_job("ai-1"))
    await broker.drain()
    await publish_job(broker, _pix_receipt_job("ai-9"))  # mesmo comprovante
    await broker.drain()

    assert not env.sent[1].startswith("Deixei de lado")
    assert env.sent[1] == env.sent[0]


async def test_nao_sozinho_continua_cancelando(broker, consumer, env):
    await publish_job(broker, _pix_receipt_job())
    await broker.drain()
    await publish_job(broker, make_job("não", source_message_ids=["ai-2"]))
    await broker.drain()

    assert env.sent[1] == "Ok, cancelei. Nada foi registrado."
    assert "create" not in env.calls


async def test_comprovante_guarda_a_leitura_na_extracao(broker, consumer, env):
    intent = FinancialIntent(
        intent=IntentType.create_transaction,
        transaction_type=TransactionTypeEnum.expense,
        amount=150.0,
        confidence=0.9,
    )
    reading = {"is_receipt": True, "operation": "pix", "amount": 150.0}
    job = make_job(
        "comprovante (imagem)",
        pre_extracted_intent=intent.model_dump(mode="json"),
        force_confirm=True,
        confirm_question="Confirma o lançamento?",
        receipt_reading=reading,
    )

    await publish_job(broker, job)
    await broker.drain()

    assert env.extraction_payloads[-1]["receipt"] == reading
    assert env.extraction_payloads[-1]["amount"] == 150.0


async def test_transferencia_propria_por_comprovante_explica_e_nao_lanca(broker, consumer, env):
    job = make_job(
        "comprovante (imagem)",
        response_prefix="Li o comprovante: é dinheiro entre contas suas.\n",
        pre_extracted_intent=FinancialIntent(
            intent=IntentType.unsupported_movement, amount=50.0
        ).model_dump(mode="json"),
        force_confirm=True,
        confirm_question="Confirma?",
    )

    await publish_job(broker, job)
    await broker.drain()

    assert "create" not in env.calls
    assert env.sent[0].startswith("Li o comprovante: é dinheiro entre contas suas.\n")
    assert "não é receita nem despesa" in env.sent[0]


def _broker_message(job: ProcessingJobV1):
    from src.messaging.base import BrokerMessage

    return BrokerMessage(
        body=job.model_dump_json(by_alias=True).encode(), routing_key=ROUTE_PROCESSING
    )


# ── Extração (auditoria) ─────────────────────────────────────────────────────
async def test_retry_nao_duplica_extracao_e_reusa_o_mesmo_registro(broker, consumer, env):
    """Sem isso, a segunda extração ficaria órfã: o lançamento é deduplicado
    antes e não chegaria a vinculá-la."""
    job = make_job()
    env.creator.fail_after_create = True

    await publish_job(broker, job)
    await broker._dispatch(broker.queues[ROUTE_PROCESSING].popleft(), consumer.handle)

    env.creator.fail_after_create = False
    await broker.drain()

    assert env.calls.count("log_extraction") == 2  # duas chamadas...
    assert len(env.extractions) == 1  # ...uma única extração
    assert env.extraction_duplicates == 1
    # As duas tentativas vincularam o lançamento à mesma extração.
    assert env.linked == ["ext-1", "ext-1"]


async def test_jobs_diferentes_geram_extracoes_diferentes(broker, consumer, env):
    await publish_job(broker, make_job(source_message_ids=["ai-1"]))
    await broker.drain()
    await publish_job(broker, make_job("recebi 100", source_message_ids=["ai-2"]))
    await broker.drain()

    assert len(env.extractions) == 2
    assert env.extraction_duplicates == 0


async def test_confirmacao_pendente_tambem_usa_a_chave_do_job(broker, consumer, env):
    """O ramo que só pergunta também precisa ser idempotente no retry."""
    job = make_job(
        "comprovante (imagem)",
        pre_extracted_intent=FinancialIntent(
            intent=IntentType.create_transaction,
            transaction_type=TransactionTypeEnum.expense,
            amount=99.9,
            confidence=0.9,
        ).model_dump(mode="json"),
        force_confirm=True,
        confirm_question="Confirma?",
    )

    await publish_job(broker, job)
    await broker.drain()
    # Reentrega antes do marcador de conclusão (ex.: crash logo após o ack).
    await get_state_store().forget(done_key(job.job_id))
    await publish_job(broker, job)
    await broker.drain()

    assert len(env.extractions) == 1
    assert env.extraction_duplicates == 1


# ── Entrega da resposta ──────────────────────────────────────────────────────
class FlakyMessenger:
    """Falha nas primeiras `falhas` entregas, depois entrega."""

    def __init__(self, rec: Recorder, falhas: int, erro: BaseException) -> None:
        self.rec = rec
        self.falhas = falhas
        self.erro = erro
        self.tentativas = 0

    async def send(self, phone, text):
        self.tentativas += 1
        if self.tentativas <= self.falhas:
            raise self.erro
        self.rec.sent.append(text)


async def test_falha_no_envio_retenta_so_a_entrega(broker, consumer, env, monkeypatch):
    """O retry reenvia a resposta guardada: não classifica nem cria de novo."""
    import src.services.message_processor as mp

    monkeypatch.setattr(mp, "messenger", FlakyMessenger(env, 1, TransientError("rede")))
    job = make_job()

    await publish_job(broker, job)
    await broker.drain()

    assert env.calls.count("classify") == 1
    assert env.calls.count("create") == 1
    assert env.sent == ["Lançamento criado!"]
    assert len(broker.retried) == 1
    store = get_state_store()
    assert await store.exists(done_key(job.job_id)) is True
    assert await store.get(reply_key(job.job_id)) is None


async def test_envio_recusado_nao_marca_o_job_como_concluido(broker, consumer, env, monkeypatch):
    """Antes o job virava `done` sem entrega, e reprocessar era no-op por 24h."""
    import src.services.message_processor as mp

    erro = PermanentError("WhatsApp Cloud API recusou envio: HTTP 401")
    monkeypatch.setattr(mp, "messenger", FlakyMessenger(env, 99, erro))
    job = make_job()

    await publish_job(broker, job)
    await broker.drain()

    assert len(broker.dlq) == 1
    assert env.sent == []
    store = get_state_store()
    assert await store.exists(done_key(job.job_id)) is False
    # A resposta calculada fica guardada: o reprocessamento pelo painel só entrega.
    assert await store.get(reply_key(job.job_id)) == "Lançamento criado!"


async def test_confirmacao_nao_e_reclassificada_quando_so_o_envio_falha(
    broker, consumer, env, monkeypatch
):
    """O caso que tornava o retry do job inteiro inseguro.

    Criar o lançamento consome a confirmação pendente. Reprocessar o "sim" depois
    disso o classificaria do zero, sem a pergunta que ele responde.
    """
    import src.services.message_processor as mp

    pergunta = make_job(
        "comprovante (imagem)",
        source_message_ids=["ai-1"],
        pre_extracted_intent=FinancialIntent(
            intent=IntentType.create_transaction,
            transaction_type=TransactionTypeEnum.expense,
            amount=99.9,
            description="farmácia",
            category_name="Mercado",
            confidence=0.9,
        ).model_dump(mode="json"),
        force_confirm=True,
        confirm_question="Confirma?",
    )
    await publish_job(broker, pergunta)
    await broker.drain()
    assert env.sent == ["Confirma?"]

    monkeypatch.setattr(mp, "messenger", FlakyMessenger(env, 1, TransientError("rede")))
    await publish_job(broker, make_job("sim", source_message_ids=["ai-2"]))
    await broker.drain()

    assert env.calls.count("classify") == 0
    assert env.calls.count("create") == 1
    assert env.sent == ["Confirma?", "Lançamento criado!"]


# ── Valor ausente ────────────────────────────────────────────────────────────
async def test_valor_zero_do_llm_vira_pergunta_e_a_resposta_cria_o_lancamento(
    broker, consumer, env, monkeypatch
):
    """"comprei um presente": o LLM devolve `amount: 0` em vez de nulo.

    Antes o zero seguia para a API, que recusava, e o usuário recebia um erro
    genérico. Agora ele é perguntado, e a resposta completa o lançamento.
    """
    import src.services.message_processor as mp

    class SemValor:
        async def classify(self, message, context):
            env.calls.append("classify")
            return FinancialIntent(
                intent=IntentType.create_transaction,
                transaction_type=TransactionTypeEnum.expense,
                amount=0,
                description="presente",
                category_name="Mercado",
                confidence=0.8,
            )

        def classify_with_rules(self, message, context=None):
            from src.services.intent_classifier import IntentClassifier

            return IntentClassifier(provider=None).classify_with_rules(message)

    monkeypatch.setattr(mp, "intent_classifier", SemValor())

    await publish_job(broker, make_job("comprei um presente", source_message_ids=["ai-1"]))
    await broker.drain()

    assert env.calls.count("create") == 0
    assert env.sent == ["Não identifiquei o valor. Qual foi o valor do lançamento?"]

    await publish_job(broker, make_job("foi 150 reais", source_message_ids=["ai-2"]))
    await broker.drain()

    assert env.calls.count("create") == 1
    assert list(env.created.values())[0]["amount"] == 150
    assert env.sent[-1] == "Lançamento criado!"
