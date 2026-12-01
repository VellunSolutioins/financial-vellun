"""Comprovante repetido (plano 021, Fase 3, decisão 5).

Antes de pedir a confirmação de um comprovante, o agente pergunta à API se a
mesma referência (``receipt_interpreter.receipt_ref``) já virou lançamento. Se
virou, avisa e deixa o usuário decidir: responder "sim" lança de novo (pode ser
outro pagamento igual), "não" descarta.

Falha na consulta não impede o lançamento: só não há aviso.
"""

from __future__ import annotations

import logging
from datetime import datetime
from urllib.parse import quote

from .api_client import api_client
from .clock import local_date
from .confirmation_rules import format_brl
from .metrics import metrics

logger = logging.getLogger(__name__)


def _br_date(iso: str | None) -> str | None:
    """Instante ISO (UTC) → dia em Brasília: 22h30 de 12/11 não vira 13/11."""
    try:
        instant = datetime.fromisoformat((iso or "").replace("Z", "+00:00"))
    except ValueError:
        return None
    return local_date(instant).strftime("%d/%m/%Y")


def duplicate_notice(launched: dict) -> str:
    """``"⚠️ Esse comprovante já foi lançado em 12/11/2026 (Mercado, R$ 47,50)."``"""
    when = _br_date(launched.get("launchedAt"))
    parts = [p for p in (launched.get("description"),) if p]
    if isinstance(launched.get("amount"), (int, float)):
        parts.append(format_brl(float(launched["amount"])))
    what = f" ({', '.join(parts)})" if parts else ""
    on = f" em {when}" if when else ""
    return (
        f"⚠️ Esse comprovante já foi lançado{on}{what}. "
        "Se for outro pagamento igual, responda *sim*; se não, *não*.\n"
    )


class ReceiptHistory:
    async def find_launched(self, user_id: str, ref: str) -> dict | None:
        try:
            response = await api_client.get(
                f"/internal/users/{user_id}/receipts/{quote(ref, safe='')}"
            )
        except Exception as exc:  # noqa: BLE001 — sem aviso, o lançamento segue
            logger.warning("Consulta de comprovante repetido falhou (%s)", type(exc).__name__)
            return None
        if response.status_code == 200:
            metrics.incr("receipt_duplicate")
            return response.json()
        if response.status_code != 404:
            logger.warning("Consulta de comprovante repetido: HTTP %s", response.status_code)
        return None


receipt_history = ReceiptHistory()
