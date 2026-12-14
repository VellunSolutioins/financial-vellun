"""Resolução de mídia (áudio/imagem) em conteúdo aproveitável.

Extraído de ``media_processor`` para que o **consumer de entrada** possa baixar
e interpretar a mídia fora do ciclo HTTP do webhook. O resolvedor não conhece
broker, fila nem resposta ao usuário: recebe a referência da mídia e devolve
transcrição (áudio) ou um ``FinancialIntent`` (comprovante).

Quem chama é responsável por verificar contato e assinatura **antes**, já que
transcrição e visão são operações pagas.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass

from ..config import settings
from ..schemas.financial_intent import FinancialIntent, TransactionTypeEnum
from .intent_classifier import intent_classifier
from .metrics import metrics
from .receipt_history import duplicate_notice, receipt_history
from .receipt_interpreter import (
    ASK_DIRECTION,
    EXPENSE,
    INCOME,
    SETTLE_BILL,
    Identity,
    confirmation_text,
    receipt_ref,
    to_intent,
)
from .transcription import transcription_service

#: Resultados que viram lançamento novo: só neles o aviso de repetido faz sentido.
_LAUNCHES = frozenset({EXPENSE, INCOME, ASK_DIRECTION, SETTLE_BILL})
from .whatsapp_media import whatsapp_media

logger = logging.getLogger(__name__)

# Não cita a foto: ela depende da flag `whatsapp_receipts`, e esta mensagem
# não pode prometer o que talvez esteja desligado.
UNSUPPORTED_MEDIA_MESSAGE = (
    "Esse tipo de mensagem eu ainda não consigo ler. "
    "Me mande o lançamento por texto ou áudio 🙂"
)

#: Foto com `whatsapp_receipts` desligada (plano 021, Fase 0). Respondida antes
#: do download e da visão: sem custo.
RECEIPTS_DISABLED_MESSAGE = (
    "Ainda estou aprendendo a ler comprovantes de pagamento 📸, "
    "então por enquanto me mande o lançamento por texto ou áudio, "
    'por exemplo: "paguei 150 no Pix pro João".'
)


def text_too_long_message(max_chars: int) -> str:
    """Resposta ao texto que passou do limite, com o limite explicito."""
    return (
        f"Sua mensagem passou do limite de {max_chars} caracteres e não foi processada. "
        "Pode resumir ou enviar o lançamento em uma mensagem mais curta?"
    )


DOWNLOAD_FALLBACK = "Não consegui baixar sua mídia. Pode tentar enviar novamente?"
AUDIO_FALLBACK = (
    "Não consegui entender o áudio. Pode repetir mais devagar ou digitar o lançamento?"
)
IMAGE_FALLBACK = (
    "Não consegui ler o comprovante. Pode enviar uma foto mais nítida ou digitar os dados?"
)

_TYPE_LABEL = {
    TransactionTypeEnum.income: "receita",
    TransactionTypeEnum.expense: "despesa",
}


def build_confirmation_question(intent: FinancialIntent) -> str:
    """Resumo do comprovante lido, para o usuário confirmar."""
    parts: list[str] = []
    if intent.transaction_type is not None:
        parts.append(_TYPE_LABEL.get(intent.transaction_type, ""))
    if intent.amount is not None:
        parts.append(f"R$ {intent.amount:.2f}")
    if intent.category_name:
        parts.append(f"categoria {intent.category_name}")
    if intent.transaction_date:
        parts.append(f"em {intent.transaction_date}")
    resumo = ", ".join(p for p in parts if p)
    desc = f" ({intent.description})" if intent.description else ""
    return f"Li o comprovante: {resumo}{desc}. Confirma o lançamento? (sim/não)"


@dataclass
class MediaResolution:
    """Resultado da resolução de uma mídia.

    - ``fallback_message`` preenchido → responder isso ao usuário e encerrar;
    - ``transcript`` preenchido → áudio virou texto (entra no agrupamento);
    - ``intent`` preenchido → comprovante lido (vira job próprio, com confirmação).

    No comprovante, ``response_prefix`` vai antes da resposta quando ela não
    mostra o que foi lido (ex.: transferência entre contas do usuário), e
    ``receipt`` é a leitura bruta, guardada na extração para auditoria.
    """

    fallback_message: str | None = None
    transcript: str | None = None
    intent: FinancialIntent | None = None
    confirm_question: str | None = None
    log_content: str = ""
    response_prefix: str = ""
    receipt: dict | None = None
    #: Identifica o comprovante (``receipt_interpreter.receipt_ref``): vai até a
    #: extração confirmada, para perceber quando ele chega de novo.
    receipt_ref: str | None = None


class MediaResolver:
    async def resolve(
        self,
        *,
        kind: str,
        media_id: str | None,
        media_mime: str | None,
        caption: str | None,
        context: dict,
        identity: Identity | None = None,
        user_id: str | None = None,
    ) -> MediaResolution:
        if not media_id:
            return MediaResolution(fallback_message=UNSUPPORTED_MEDIA_MESSAGE)

        media = await whatsapp_media.fetch(media_id)
        if media is None:
            return MediaResolution(fallback_message=DOWNLOAD_FALLBACK)
        content, mime = media

        if kind == "audio":
            return await self._resolve_audio(content, media_mime or mime)
        if kind == "image":
            return await self.interpret_image(
                content, media_mime or mime, caption, context, identity, user_id
            )
        return MediaResolution(fallback_message=UNSUPPORTED_MEDIA_MESSAGE)

    async def _resolve_audio(self, content: bytes, mime: str) -> MediaResolution:
        transcript = await transcription_service.transcribe(content, mime)
        if not transcript:
            return MediaResolution(fallback_message=AUDIO_FALLBACK)
        return MediaResolution(transcript=transcript, log_content=transcript)

    async def interpret_image(
        self,
        content: bytes,
        mime: str,
        caption: str | None,
        context: dict,
        identity: Identity | None = None,
        user_id: str | None = None,
    ) -> MediaResolution:
        """Comprovante → lançamento. Também usado pelo caminho legado do pipeline.

        Com ``user_id``, avisa quando o mesmo comprovante já foi lançado.
        """
        if (settings.receipt_reader or "structured").strip().lower() == "legacy":
            return await self._legacy_image(content, mime, caption, context)

        reading = await intent_classifier.read_receipt(content, mime, caption, context)
        if reading is None:
            return MediaResolution(fallback_message=IMAGE_FALLBACK)
        result = to_intent(reading, identity, caption, context)
        metrics.incr(f"receipt_outcome_{result.outcome}")
        if result.intent is None:
            return MediaResolution(fallback_message=IMAGE_FALLBACK)

        # A pergunta mostra o que foi lido: com quem, em que sentido (Fase 3).
        question = confirmation_text(reading, result) or build_confirmation_question(
            result.intent
        )
        ref = receipt_ref(reading)
        if user_id and ref and question and result.outcome in _LAUNCHES:
            # Mesmo comprovante já lançado: avisa e deixa o usuário decidir.
            launched = await receipt_history.find_launched(user_id, ref)
            if launched is not None:
                question = duplicate_notice(launched) + question
        return MediaResolution(
            intent=result.intent,
            confirm_question=question,
            log_content=caption or "[comprovante]",
            response_prefix=result.response_prefix,
            receipt=reading.model_dump(mode="json"),
            receipt_ref=ref,
        )

    async def _legacy_image(
        self, content: bytes, mime: str, caption: str | None, context: dict
    ) -> MediaResolution:
        """``RECEIPT_READER=legacy``: o modelo lê e decide numa resposta só."""
        intent = await intent_classifier.classify_image(content, mime, caption, context)
        # Sem visão disponível, falha de leitura, ou sem valor → fallback.
        if intent is None or intent.amount is None:
            return MediaResolution(fallback_message=IMAGE_FALLBACK)
        return MediaResolution(
            intent=intent,
            confirm_question=build_confirmation_question(intent),
            log_content=caption or "[comprovante]",
        )


media_resolver = MediaResolver()
