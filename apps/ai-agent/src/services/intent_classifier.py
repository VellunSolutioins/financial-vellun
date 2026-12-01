"""Interpretador de mensagens em linguagem natural.

Estratégia principal: LLM (quando configurado). Fallback: regras simples
(regex + dicionário de palavras-chave), garantindo que o fluxo continue
funcionando mesmo sem `OPENAI_API_KEY`.
"""

import logging
import re
import time
from datetime import date

from ..schemas.financial_intent import (
    AccountKindEnum,
    EntryChanges,
    FinancialIntent,
    IntentType,
    RecurrenceTypeEnum,
    SummaryFocusEnum,
    TargetRef,
    TransactionTypeEnum,
)
from ..schemas.receipt_reading import ReceiptReading
from .clock import today_local
from .llm.base import LlmProvider
from .llm.factory import create_llm_provider
from .llm.failures import report_failure
from .metrics import metrics
from .reply_parsers import (
    detect_recurrence,
    match_names,
    normalize,
    parse_amount,
    parse_date,
    parse_period,
    parse_summary_focus,
    tokens,
    without_period,
)

logger = logging.getLogger(__name__)

EXPENSE_KEYWORDS = (
    "gastei", "paguei", "comprei", "compra", "gasto", "despesa", "gastando", "pagamento",
)
INCOME_KEYWORDS = (
    "recebi", "ganhei", "recebimento", "entrou", "receita", "caiu", "vendi", "venda",
    "receber",
)
#: Dar baixa em algo já lançado ("marca a luz como paga", "já paguei o aluguel").
#: Comparados sem acento. "Paguei a luz", sem estes sinais, segue como
#: lançamento: a oferta de baixa antes de criar cobre o caso.
SETTLE_KEYWORDS = (
    "como pago", "como paga", "como recebid", "dar baixa", "dei baixa", "da baixa",
    "ja paguei", "ja recebi", "ja foi pag", "quitei",
)
#: Com "fatura" na frase, indicam o pagamento dela.
INVOICE_PAYMENT_WORDS = ("paguei", "pagar", "pago", "pagamento", "quitei", "quitar")
#: Conta a pagar ("boleto de 300 vence sexta"): despesa, sem verbo de gasto.
#: A receita é conferida antes: "vou receber 800, vence dia 10" é receita.
BILL_KEYWORDS = ("boleto", "vence", "vencimento", "pagar")
QUERY_KEYWORDS = ("resumo", "saldo", "quanto", "balanço", "balanco", "relatório", "relatorio")
# Perguntas sobre contas em aberto ("o que tenho pra pagar?"). Só valem como
# consulta numa pergunta (ver QUESTION_RE): "conta de luz a pagar vence dia
# 20", sem valor, é um lançamento a que falta o valor.
UPCOMING_QUERY_KEYWORDS = ("pra pagar", "para pagar", "a pagar", "a vencer", "o que vence")
#: Sinal de pergunta: "?" ou uma abertura típica ("quanto…", "qual…", "o que…").
QUESTION_RE = re.compile(
    r"\?"
    r"|^\s*(quanto|quantos|quanta|qual|quais|o que|oque|como|cade|mostra"
    r"|me (mostra|manda|passa|diz))\b"
)
HELP_KEYWORDS = ("ajuda", "help", "socorro", "como funciona", "o que voce faz", "o que você faz")
CANCEL_KEYWORDS = (
    "cancela", "cancelar", "apaga", "apagar", "desfaz", "desfazer", "remove",
    "exclui", "excluir", "exclua", "deleta", "deletar",
)
CORRECT_KEYWORDS = (
    "corrige", "corrigir", "corrija", "errei", "na verdade", "muda", "mudar", "ajusta",
    "altera", "alterar",
)
#: Numa correção, a data dita é a nova ("foi dia 20", "era ontem", "a data
#: é 10/11"), e não a que aponta o lançamento ("o mercado de ontem").
DATE_CHANGE_RE = re.compile(
    r"\b(?:era|foi|e|eh|seria)\s+(?:no\s+|em\s+)?(?:dia\b|ontem|hoje|anteontem|\d{1,2}/\d{1,2})"
    r"|\bdata\b"
)
#: "O último" / "a última" num pedido de correção ou exclusão.
LAST_RE = re.compile(r"\bultim[oa]s?\b")
# Dinheiro que só muda de lugar entre contas do usuário: não é receita nem
# despesa (docs/adrs/0018). O agente não registra; orienta a usar o app.
MOVEMENT_KEYWORDS = (
    "entre minhas contas", "para minha conta", "pra minha conta", "da minha conta para",
    "transferi para a poupança", "transferi pra poupança", "para a poupança",
    "apliquei", "aportei", "aporte", "resgatei", "resgate",
    "empréstimo", "emprestimo", "financiamento", "amortizei", "amortização", "amortizacao",
)
# A IA só escolhe conta ou cartão quando a mensagem diz (docs/adrs/0020): sem
# um destes sinais, vale o padrão do usuário. Comparados sem acento.
ACCOUNT_HINT_RE = re.compile(
    # "da conta de luz" é a conta que se paga, não a conta bancária.
    r"\b(n[ao]|d[ao]|pel[ao]|minha) conta\b(?! de\b)"
    r"|\bdebito\b|\bpix\b|\bdinheiro\b|\bespecie\b|\btransferi"
)
CARD_HINT_RE = re.compile(r"\bcartao\b|\bcredito\b|\bfatura\b")
#: Palavras de nome de conta que não identificam nenhuma em particular.
GENERIC_ACCOUNT_WORDS = frozenset(
    {"conta", "cartao", "credito", "debito", "de", "do", "da", "corrente", "poupanca"}
)

# Palavra-chave -> nome de categoria padrão (do seed §7).
CATEGORY_KEYWORDS: dict[str, str] = {
    "mercado": "Mercado",
    "supermercado": "Mercado",
    "feira": "Mercado",
    "almoço": "Alimentação",
    "almoco": "Alimentação",
    "jantar": "Alimentação",
    "lanche": "Alimentação",
    "restaurante": "Alimentação",
    "comida": "Alimentação",
    "padaria": "Alimentação",
    "café": "Alimentação",
    "cafe": "Alimentação",
    "uber": "Transporte",
    "ônibus": "Transporte",
    "onibus": "Transporte",
    "gasolina": "Transporte",
    "combustível": "Transporte",
    "combustivel": "Transporte",
    "metrô": "Transporte",
    "metro": "Transporte",
    "táxi": "Transporte",
    "taxi": "Transporte",
    "transporte": "Transporte",
    "aluguel": "Aluguel",
    "condomínio": "Moradia",
    "condominio": "Moradia",
    "luz": "Moradia",
    "água": "Moradia",
    "agua": "Moradia",
    "internet": "Moradia",
    "médico": "Saúde",
    "medico": "Saúde",
    "farmácia": "Saúde",
    "farmacia": "Saúde",
    "remédio": "Saúde",
    "remedio": "Saúde",
    "dentista": "Saúde",
    "escola": "Educação",
    "curso": "Educação",
    "faculdade": "Educação",
    "livro": "Educação",
    "cinema": "Lazer",
    "viagem": "Lazer",
    "show": "Lazer",
    "bar": "Lazer",
    "salário": "Salário",
    "salario": "Salário",
    "investimento": "Investimentos",
    "dividendo": "Investimentos",
    "marketing": "Marketing",
    "software": "Software",
    "imposto": "Impostos",
    "fornecedor": "Fornecedores",
    "venda": "Vendas",
}

_UNSET = object()


def _reference_date(context: dict) -> date:
    """"Hoje" da mensagem: a data do contexto (quando ela chegou) ou o dia atual."""
    try:
        return date.fromisoformat(context["today"])
    except (KeyError, TypeError, ValueError):
        return today_local()


def _catalog_names(context: dict, tx_type: TransactionTypeEnum | None) -> list[str] | None:
    """Categorias do usuário compatíveis com o tipo; ``None`` sem catálogo."""
    typed_key = {
        TransactionTypeEnum.income: "income_categories",
        TransactionTypeEnum.expense: "expense_categories",
    }.get(tx_type)
    names = context.get(typed_key) if typed_key and typed_key in context else None
    if names is None:
        names = context.get("categories")
    return list(names) if names else None


class IntentClassifier:
    def __init__(self, provider: LlmProvider | None | object = _UNSET) -> None:
        # `provider` ausente -> usa a factory; `provider=None` -> apenas regras;
        # uma instância -> injeção explícita (útil em testes).
        if provider is _UNSET:
            self._provider: LlmProvider | None = create_llm_provider()
        else:
            self._provider = provider  # type: ignore[assignment]

    async def classify(self, message: str, user_context: dict | None = None) -> FinancialIntent:
        # `context` carrega `recent_messages` (histórico) além de categorias/
        # contas/data; é repassado integralmente ao provider de LLM. O fallback
        # de regras ignora o histórico, mas não quebra com ele presente.
        context = user_context or {}

        if self._provider is not None:
            started = time.monotonic()
            try:
                intent = await self._provider.extract_intent(message, context)
                metrics.incr("llm_success")
                metrics.observe_ms("llm_latency_ms", (time.monotonic() - started) * 1000)
                if self._should_prefer_rule_transaction(message, intent):
                    logger.info(
                        "LLM classificou como %s, mas a mensagem parece novo lançamento; "
                        "usando regras",
                        intent.intent,
                    )
                    return self._classify_with_rules(message, context)
                if (
                    intent.intent == IntentType.create_transaction
                    and self._is_invoice_payment(message.lower())
                ):
                    # Pagar a fatura não é gasto: lançado como despesa, contaria
                    # a compra duas vezes (no cartão e no pagamento).
                    logger.info("LLM tomou pagamento de fatura por lançamento; usando regras")
                    metrics.incr("llm_rules_override_intent")
                    return self._classify_with_rules(message, context)
                if self._should_prefer_rule_query(message, intent):
                    logger.info("LLM pediu valor de uma pergunta; tratando como consulta")
                    metrics.incr("llm_rules_override_intent")
                    return self._summary_query(message, context)
                return self._finalize(self._reconcile_with_rules(message, intent))
            except Exception as exc:  # noqa: BLE001 — falha do LLM aciona o fallback
                metrics.incr("llm_fallback")
                report_failure(logger, "LLM falhou; usando fallback de regras", exc)

        return self._classify_with_rules(message, context)

    def classify_with_rules(self, message: str, context: dict | None = None) -> FinancialIntent:
        """Classificação síncrona apenas por regras (útil para respostas de confirmação)."""
        return self._classify_with_rules(message, context or {})

    async def classify_image(
        self, image_bytes: bytes, mime: str, caption: str | None, context: dict | None = None
    ) -> FinancialIntent | None:
        """Extrai a intenção de uma imagem (comprovante) via LLM de visão.

        Retorna ``None`` quando não há provider com suporte a visão ou em falha —
        sinalizando ao chamador para responder com uma mensagem de fallback.
        """
        if self._provider is None or not self._provider.supports_vision:
            return None
        try:
            intent = await self._provider.extract_intent_from_image(
                image_bytes, mime, caption, context or {}
            )
            metrics.incr("vision_success")
            return self._finalize(intent)
        except Exception as exc:  # noqa: BLE001 — sem fallback de regras para imagem
            metrics.incr("vision_fail")
            report_failure(logger, "Falha na extração por visão", exc)
            return None

    async def read_receipt(
        self, image_bytes: bytes, mime: str, caption: str | None, context: dict | None = None
    ) -> ReceiptReading | None:
        """Transcreve o comprovante (plano 021); ``None`` sem visão ou em falha."""
        if self._provider is None or not self._provider.supports_vision:
            return None
        try:
            reading = await self._provider.read_receipt(image_bytes, mime, caption, context or {})
            metrics.incr("vision_success")
            return reading
        except Exception as exc:  # noqa: BLE001 — sem fallback de regras para imagem
            metrics.incr("vision_fail")
            report_failure(logger, "Falha na leitura do comprovante", exc)
            return None

    # ── Regras ────────────────────────────────────────────────────────────
    def _classify_with_rules(self, message: str, context: dict) -> FinancialIntent:
        text = message.lower().strip()

        if self._has_any(text, HELP_KEYWORDS):
            return FinancialIntent(intent=IntentType.help, confidence=0.9)
        if self._is_invoice_payment(text):
            return FinancialIntent(
                intent=IntentType.pay_invoice,
                amount=self._extract_amount(text),
                transaction_date=self._said_date(text, context),
                confidence=0.8,
            )
        if self._has_any(normalize(text), SETTLE_KEYWORDS):
            income = "receb" in normalize(text)
            tx_type = TransactionTypeEnum.income if income else TransactionTypeEnum.expense
            return FinancialIntent(
                intent=IntentType.settle_bill,
                transaction_type=tx_type,
                amount=self._extract_amount(text),
                description=message.strip(),
                category_name=self._detect_category(text, context, tx_type),
                transaction_date=self._said_date(text, context),
                confidence=0.8,
            )
        if self._has_any(text, CANCEL_KEYWORDS):
            # "Apaga o mercado de 50 de ontem": valor e data apontam o lançamento.
            return FinancialIntent(
                intent=IntentType.cancel_last,
                target=TargetRef(
                    last=bool(LAST_RE.search(normalize(text))),
                    description=message.strip(),
                    amount=self._extract_amount(text),
                    date=self._said_date(text, context),
                ),
                confidence=0.85,
            )
        if self._has_any(text, CORRECT_KEYWORDS):
            # "Corrige o último, foi 45": valor e data são o que muda.
            return FinancialIntent(
                intent=IntentType.correct_last,
                target=TargetRef(
                    last=bool(LAST_RE.search(normalize(text))),
                    description=message.strip(),
                ),
                changes=EntryChanges(
                    amount=self._extract_amount(text),
                    transaction_date=self._said_date(text, context),
                ),
                confidence=0.8,
            )
        if self._is_query(text):
            return self._summary_query(message, context)
        if self._has_any(text, MOVEMENT_KEYWORDS) and not self._has_any(
            text, ("juros", "tarifa", "rendimento", "rendeu")
        ):
            return FinancialIntent(intent=IntentType.unsupported_movement, confidence=0.8)

        transaction_type = self._detect_type(text)
        amount = self._extract_amount(text)
        if amount is None and transaction_type is None:
            # Sem valor e sem verbo de gasto/receita ("oi", "tudo bem?"): não é
            # um lançamento. Antes virava "Não identifiquei o valor…".
            return FinancialIntent(intent=IntentType.unknown, confidence=0.3)

        category_name = self._detect_category(text, context, transaction_type)
        today = _reference_date(context)
        transaction_date = parse_date(text, today) or today
        recurrence = detect_recurrence(text)

        intent = FinancialIntent(
            intent=IntentType.create_transaction,
            transaction_type=transaction_type,
            amount=amount,
            description=message.strip(),
            category_name=category_name,
            transaction_date=transaction_date.isoformat(),
            recurrence_type=recurrence.recurrence_type,
            installments=recurrence.installments,
            amount_basis=recurrence.amount_basis,
            recurrence_frequency=recurrence.frequency,
            occurrences=recurrence.occurrences,
        )

        intent.confidence = self._estimate_confidence(intent)
        return self._finalize(intent)

    @staticmethod
    def _is_invoice_payment(text: str) -> bool:
        """"Paguei a fatura do Nubank": pagamento da fatura, não um gasto."""
        normalized = normalize(text)
        return "fatura" in normalized and any(
            word in normalized for word in INVOICE_PAYMENT_WORDS
        )

    @staticmethod
    def _said_date(text: str, context: dict) -> str | None:
        """A data dita na mensagem, ou ``None`` (quem usa decide o padrão)."""
        said = parse_date(text, _reference_date(context))
        return said.isoformat() if said else None

    def _is_query(self, text: str) -> bool:
        """Pergunta sobre os próprios números ("quanto gastei com mercado?").

        Sem valor na frase: "quanto" com valor ("paguei 50, quanto sobra?") não
        é consulta. Antes, "quanto gastei" tinha "gastei" e caía na criação,
        que perguntava o valor do lançamento.
        """
        if parse_amount(without_period(text)) is not None:
            return False
        if self._has_any(text, QUERY_KEYWORDS):
            return True
        return self._has_any(text, UPCOMING_QUERY_KEYWORDS) and self._is_question(text)

    @staticmethod
    def _is_question(text: str) -> bool:
        return QUESTION_RE.search(normalize(text)) is not None

    def _summary_query(self, message: str, context: dict) -> FinancialIntent:
        """Consulta de resumo pelas regras: foco, período e categoria."""
        text = message.lower().strip()
        focus = parse_summary_focus(message)
        period = parse_period(message, _reference_date(context))
        category = None
        if focus == SummaryFocusEnum.spending:
            category = self._detect_category(text, context, TransactionTypeEnum.expense)
        return FinancialIntent(
            intent=IntentType.query_summary,
            summary_focus=focus,
            period_start=period[0].isoformat() if period else None,
            period_end=period[1].isoformat() if period else None,
            category_name=category,
            confidence=0.85,
        )

    def _should_prefer_rule_query(self, message: str, intent: FinancialIntent) -> bool:
        """O LLM tomou uma pergunta por lançamento sem valor.

        Só com sinal de pergunta: sem ele, o LLM pode ter razão e faltar só o
        valor ("paguei o saldo do cartão"), e quem decide é a pergunta do valor.
        """
        if intent.intent != IntentType.create_transaction or intent.amount:
            return False
        text = message.lower().strip()
        return self._is_query(text) and self._is_question(text)

    def _detect_type(self, text: str) -> TransactionTypeEnum | None:
        if self._has_any(text, INCOME_KEYWORDS):
            return TransactionTypeEnum.income
        if self._has_any(text, EXPENSE_KEYWORDS + BILL_KEYWORDS):
            return TransactionTypeEnum.expense
        return None

    def _extract_amount(self, text: str) -> float | None:
        # Ignora datas, "10x" e "12 meses": em "10x de 300" o valor é 300.
        return parse_amount(text)

    def _detect_category(
        self, text: str, context: dict, tx_type: TransactionTypeEnum | None
    ) -> str | None:
        """Categoria pela palavra-chave, desde que exista no catálogo do usuário.

        O dicionário tem nomes dos dois perfis (PF e PJ): sem a checagem, um
        "aluguel" sugeria uma categoria que o usuário nem tem. Sem catálogo
        (API fora), vale o nome padrão.
        """
        names = _catalog_names(context, tx_type)
        for keyword, category in CATEGORY_KEYWORDS.items():
            if keyword not in text:
                continue
            if names is None:
                return category
            matches = match_names(category, names)
            if matches:
                return names[matches[0]]
        # O próprio nome de uma categoria do usuário citado na mensagem ("pets").
        normalized = normalize(text)
        for name in names or []:
            if len(name) >= 3 and normalize(name) in normalized:
                return name
        return None

    def _estimate_confidence(self, intent: FinancialIntent) -> float:
        score = 0.0
        if intent.transaction_type is not None:
            score += 0.4
        if intent.amount is not None:
            score += 0.4
        if intent.category_name is not None:
            score += 0.2
        return round(score, 2)

    def _finalize(self, intent: FinancialIntent) -> FinancialIntent:
        """Marca necessidade de confirmação quando faltam dados essenciais."""
        if intent.intent != IntentType.create_transaction:
            return intent

        if intent.amount is None:
            intent.needs_confirmation = True
            intent.confirmation_question = (
                intent.confirmation_question or "Qual foi o valor do lançamento?"
            )
        elif intent.transaction_type is None:
            intent.needs_confirmation = True
            intent.confirmation_question = (
                intent.confirmation_question
                or "Esse lançamento é uma receita ou uma despesa?"
            )
        elif intent.category_name is None:
            intent.needs_confirmation = True
            intent.confirmation_question = (
                intent.confirmation_question or "Em qual categoria devo registrar?"
            )

        return intent

    def _reconcile_with_rules(self, message: str, intent: FinancialIntent) -> FinancialIntent:
        """Confere a extração do LLM com o que a mensagem diz literalmente.

        O LLM já trocou "gasto de 36,65 em 2x" (total) por "2x de 36,65"
        (parcela) e gravou o dobro. Onde a frase tem sinal inequívoco — "em
        2x", "V em Nx", "Nx de V" —, vale a regra; sem sinal, fica o LLM.
        """
        if intent.intent in (IntentType.settle_bill, IntentType.pay_invoice):
            # O LLM preenchia a conta mais óbvia ("Itaú") em "paguei a fatura do
            # Nubank": o pagamento sairia dela sem perguntar.
            self._drop_unmentioned_account(message, intent)
            if intent.card_name and not self._mentions(message, intent.card_name):
                self._override(intent, "card_name", None)
            return intent
        if intent.intent in (IntentType.correct_last, IntentType.cancel_last):
            self._reconcile_edit(message, intent)
            return intent
        if intent.intent != IntentType.create_transaction:
            return intent

        hint = detect_recurrence(message)
        if hint.recurrence_type == RecurrenceTypeEnum.parcelado and hint.installments:
            if intent.recurrence_type != RecurrenceTypeEnum.parcelado:
                self._override(intent, "recurrence_type", RecurrenceTypeEnum.parcelado)
                intent.recurrence_frequency = None
                intent.occurrences = None
            if intent.installments != hint.installments:
                self._override(intent, "installments", hint.installments)

        if intent.recurrence_type == RecurrenceTypeEnum.parcelado:
            if hint.basis_ambiguous:
                # Os dois formatos na frase: pergunta em vez de confiar no LLM.
                if intent.amount_basis is not None:
                    self._override(intent, "amount_basis", None)
            elif hint.amount_basis is not None and intent.amount_basis != hint.amount_basis:
                self._override(intent, "amount_basis", hint.amount_basis)

            # O prompt pede para não multiplicar nem dividir; se o LLM fez a
            # conta, volta o número que o usuário digitou.
            typed = parse_amount(message.lower())
            count = intent.installments
            if typed and count and intent.amount and intent.amount != typed:
                if any(
                    abs(intent.amount - candidate) < 0.011
                    for candidate in (typed * count, typed / count)
                ):
                    self._override(intent, "amount", typed)

        # "Outros" é o curinga do LLM quando nada se encaixa; o combinado é
        # perguntar, a menos que o próprio usuário tenha dito "outros".
        if (
            intent.category_name
            and normalize(intent.category_name) == "outros"
            and not re.search(r"\boutros?\b", normalize(message))
        ):
            self._override(intent, "category_name", None)

        self._drop_unmentioned_account(message, intent)
        return intent

    def _drop_unmentioned_account(self, message: str, intent: FinancialIntent) -> None:
        """Conta ou cartão só valem se a mensagem disser (docs/adrs/0020).

        Em produção o LLM devolvia ``account_kind="account"`` (e às vezes o
        nome da conta mais óbvia) para "compra de capa do celular no valor de
        38,60". Isso passava por cima do cartão que o usuário marcou como
        padrão. Sem sinal no texto, os campos são anulados e quem decide é
        ``transaction_creator.resolve_account``: o padrão do usuário.
        """
        text = normalize(message)
        words = set(tokens(message))

        if intent.account_name:
            name_words = tokens(intent.account_name)
            distinctive = [w for w in name_words if w not in GENERIC_ACCOUNT_WORDS]
            # Nome só de palavras genéricas ("Conta corrente"): precisa vir inteiro.
            mentioned = (
                any(w in words for w in distinctive)
                if distinctive
                else bool(name_words) and all(w in words for w in name_words)
            )
            if not mentioned:
                self._override(intent, "account_name", None)

        names_card = bool(intent.account_name) and "(cartao de credito)" in normalize(
            intent.account_name
        )
        names_account = bool(intent.account_name) and not names_card
        if (
            intent.account_kind == AccountKindEnum.account
            and not names_account
            and not ACCOUNT_HINT_RE.search(text)
        ):
            self._override(intent, "account_kind", None)
        elif (
            intent.account_kind == AccountKindEnum.card
            and not names_card
            and not CARD_HINT_RE.search(text)
        ):
            self._override(intent, "account_kind", None)

    def _reconcile_edit(self, message: str, intent: FinancialIntent) -> None:
        """Corrigir/excluir (Fase 3): o que a mensagem não diz não vale.

        Com o LLM real: data de hoje preenchida sem data na frase ("errei, foi
        45" mudaria a data), a mesma data no alvo e na mudança, e conta nova
        não citada.
        """
        text = normalize(message)
        target = intent.target
        changes = intent.changes if intent.intent == IntentType.correct_last else None
        if intent.intent == IntentType.cancel_last and intent.changes is not None:
            intent.changes = None
        if parse_date(text, today_local()) is None:
            if target is not None and target.date:
                self._override(target, "date", None)
            if changes is not None and changes.transaction_date:
                self._override(changes, "transaction_date", None)
        elif target is not None and changes is not None:
            # "Foi dia 20", "era ontem": a data estava errada (mudança). "O
            # mercado de ontem": a data aponta o lançamento (alvo).
            fixes_date = bool(DATE_CHANGE_RE.search(text))
            if target.date and changes.transaction_date:
                if fixes_date:
                    self._override(target, "date", None)
                else:
                    self._override(changes, "transaction_date", None)
            elif target.date and fixes_date:
                changes.transaction_date = target.date
                self._override(target, "date", None)
            elif changes.transaction_date and not fixes_date:
                target.date = changes.transaction_date
                self._override(changes, "transaction_date", None)
        if changes is not None:
            # Conta nova que a mensagem não cita: o LLM completou por conta.
            name = changes.account_name
            if name and not self._mentions(message, name):
                self._override(changes, "account_name", None)

    @staticmethod
    def _mentions(message: str, name: str) -> bool:
        """A mensagem cita o nome (alguma palavra que o distingue)."""
        words = set(tokens(message))
        name_words = [w for w in tokens(name) if w not in GENERIC_ACCOUNT_WORDS]
        return any(w in words for w in name_words)

    @staticmethod
    def _override(
        intent: FinancialIntent | EntryChanges | TargetRef, field: str, value: object
    ) -> None:
        logger.info(
            "Regras sobrescreveram %s do LLM: %r -> %r", field, getattr(intent, field), value
        )
        metrics.incr(f"llm_rules_override_{field}")
        setattr(intent, field, value)

    def _should_prefer_rule_transaction(self, message: str, intent: FinancialIntent) -> bool:
        text = message.lower().strip()
        if intent.intent == IntentType.query_summary:
            # Consulta não tem valor a registrar. Em produção o LLM tomou "conta
            # de internet de 100 vence dia 20" por "o que tenho pra pagar?" e a
            # conta não foi registrada. Com valor na frase, decidem as regras.
            return parse_amount(without_period(text)) is not None
        if intent.intent not in (IntentType.cancel_last, IntentType.correct_last):
            return False
        if self._has_any(text, CANCEL_KEYWORDS + CORRECT_KEYWORDS):
            return False
        return self._extract_amount(text) is not None and self._detect_type(text) is not None

    @staticmethod
    def _has_any(text: str, keywords: tuple[str, ...]) -> bool:
        return any(keyword in text for keyword in keywords)


intent_classifier = IntentClassifier()
