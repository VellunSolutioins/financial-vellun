"""Avalia a leitura de comprovantes numa coleção rotulada (docs/plans/021).

Roda cada imagem da coleção pelo mesmo caminho da produção, compara com o
esperado e mostra o placar: acerto do resultado, do valor e da data, erros
graves, tokens, custo e latência. Cada execução fica salva em ``reports/``.

Dois leitores (``--reader``, padrão ``RECEIPT_READER``):

- ``structured`` (Fase 2, o da produção): o modelo só transcreve o comprovante e
  o ``receipt_interpreter`` decide o lançamento, com a identidade de
  ``identity.json``;
- ``legacy``: o modelo decide tudo numa resposta só. É a linha de base.

    cd apps/ai-agent
    .venv\\Scripts\\python.exe scripts/eval_receipts.py init     # cria a pasta e os modelos
    .venv\\Scripts\\python.exe scripts/eval_receipts.py run      # roda e mostra o placar
    .venv\\Scripts\\python.exe scripts/eval_receipts.py run --reader legacy --label baseline
    .venv\\Scripts\\python.exe scripts/eval_receipts.py run --model gpt-4o --detail high
    .venv\\Scripts\\python.exe scripts/eval_receipts.py run --only "nubank-*" --group pix_enviado

> Chama a OpenAI de verdade (é pago), com a chave do ``.env`` do agente. Não
> entra no pytest.

Coleção (padrão ``apps/ai-agent/.eval/receipts/``, fora do git — os
comprovantes têm nome, documento e valores de terceiros)::

    context.json        catálogo que vai no prompt (categorias, contas, perfil)
    identity.json       titular dos comprovantes: {"names": [...], "documents": [...]}
    nubank-pix-1.jpg    a imagem (.jpg, .jpeg, .png ou .webp)
    nubank-pix-1.json   o esperado; ``init`` cria um modelo para cada imagem sem .json
    reports/            um JSON por execução

Esperado (``<imagem>.json``)::

    {
      "bank": "nubank",
      "group": "pix_enviado",
      "caption": null,            legenda enviada junto da foto, se o caso tiver
      "expected": {
        "outcome": "expense",     ver abaixo
        "amount": "150,00",       número ou texto BR; null se não se aplica
        "date": "2026-11-28",     data do comprovante; null se não se aplica
        "status": "completed",    opcional: completed | scheduled
        "operation": "pix"        opcional: ver ReceiptOperation
      },
      "notes": ""
    }

``outcome`` é o que o usuário deveria ver:

    expense / income   lançamento de despesa / de receita
    own_transfer       transferência entre contas próprias (não lança)
    settle_bill        baixa de uma conta já lançada em aberto (boleto, consumo)
    pay_invoice        pagamento da fatura do cartão
    ask_direction      não dá para saber se saiu ou entrou; o agente pergunta
    not_receipt        não é comprovante, ou está ilegível; o agente pede outra foto

Casos com ``outcome`` nulo ainda não foram rotulados e ficam de fora do placar.
Agendamento (Pix ou boleto agendado) é rotulado pelo sentido, com ``date`` =
data agendada: ele vira lançamento em aberto nessa data (plano 021, decisão 3).
"""

from __future__ import annotations

import argparse
import asyncio
import contextvars
import fnmatch
import json
import os
import re
import sys
import time
from datetime import datetime
from pathlib import Path
from typing import Any

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

AGENTE = Path(__file__).resolve().parent.parent
DEFAULT_COLLECTION = AGENTE / ".eval" / "receipts"

IMAGE_MIME = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
}

OUTCOMES = (
    "expense",
    "income",
    "own_transfer",
    "settle_bill",
    "pay_invoice",
    "ask_direction",
    "not_receipt",
)
#: Resultados que viram lançamento ou movimentação no app.
LAUNCHES = frozenset({"expense", "income", "settle_bill", "pay_invoice"})
#: Resultados em que lançar qualquer coisa é erro grave.
MUST_NOT_LAUNCH = frozenset({"not_receipt", "own_transfer"})

#: USD por 1M de tokens (entrada, saída). Conferir na tabela da OpenAI antes de
#: decidir com base no custo; ``--price-in``/``--price-out`` sobrescrevem.
PRICES = {
    "gpt-4o-mini": (0.15, 0.60),
    "gpt-4o": (2.50, 10.00),
}

CONTEXT_TEMPLATE = {
    "profile_type": "individual",
    "expense_categories": [
        "Alimentação",
        "Mercado",
        "Moradia",
        "Transporte",
        "Saúde",
        "Educação",
        "Lazer",
        "Streaming",
        "Delivery",
        "Restaurante",
        "Juros e tarifas",
        "Outros",
    ],
    "income_categories": ["Salário", "Investimentos", "Outros"],
    "accounts": ["Nubank", "Itaú", "Nubank (cartão de crédito)"],
}

IDENTITY_TEMPLATE = {"names": [], "documents": []}


# ── Rótulos ─────────────────────────────────────────────────────────────────


def parse_amount(value: Any) -> float | None:
    """Valor esperado: número, ou texto BR ("1.500,00") ou com ponto decimal."""
    if value is None or value == "":
        return None
    if isinstance(value, (int, float)):
        return float(value)
    text = str(value).strip().replace("R$", "").replace(" ", "")
    if "," in text:
        text = text.replace(".", "").replace(",", ".")
    return float(text)


def expected_template(image: Path) -> dict:
    bank = image.stem.split("-", 1)[0].lower() if "-" in image.stem else None
    return {
        "bank": bank,
        "group": None,
        "caption": None,
        "expected": {"outcome": None, "amount": None, "date": None},
        "notes": "",
    }


def init_collection(folder: Path) -> list[str]:
    """Cria a pasta, os modelos e um .json para cada imagem sem rótulo.

    Idempotente: não sobrescreve nada que já exista. Devolve o que criou.
    """
    created: list[str] = []
    folder.mkdir(parents=True, exist_ok=True)
    for name, template in (("context.json", CONTEXT_TEMPLATE), ("identity.json", IDENTITY_TEMPLATE)):
        path = folder / name
        if not path.exists():
            path.write_text(json.dumps(template, ensure_ascii=False, indent=2) + "\n", "utf-8")
            created.append(name)
    for image in sorted(_images(folder)):
        label = image.with_suffix(".json")
        if not label.exists():
            label.write_text(
                json.dumps(expected_template(image), ensure_ascii=False, indent=2) + "\n", "utf-8"
            )
            created.append(label.name)
    return created


def _images(folder: Path) -> list[Path]:
    return [p for p in folder.iterdir() if p.is_file() and p.suffix.lower() in IMAGE_MIME]


def load_items(
    folder: Path, only: str | None = None, group: str | None = None
) -> tuple[list[dict], list[str]]:
    """Casos rotulados da coleção, e os avisos (sem .json, sem rótulo, inválido)."""
    items: list[dict] = []
    warnings: list[str] = []
    for image in sorted(_images(folder)):
        if only and not fnmatch.fnmatch(image.stem, only):
            continue
        label_path = image.with_suffix(".json")
        if not label_path.exists():
            warnings.append(f"{image.name}: sem .json (rode `init`)")
            continue
        try:
            label = json.loads(label_path.read_text("utf-8"))
            expected = label.get("expected") or {}
            outcome = expected.get("outcome")
            if outcome is None:
                warnings.append(f"{image.name}: ainda sem `outcome`")
                continue
            if outcome not in OUTCOMES:
                warnings.append(f"{image.name}: `outcome` inválido ({outcome})")
                continue
            if group and label.get("group") != group:
                continue
            items.append(
                {
                    "name": image.stem,
                    "image": image,
                    "mime": IMAGE_MIME[image.suffix.lower()],
                    "bank": label.get("bank") or "?",
                    "group": label.get("group") or "?",
                    "caption": label.get("caption"),
                    "today": label.get("today"),
                    "expected": {
                        "outcome": outcome,
                        "amount": parse_amount(expected.get("amount")),
                        "date": expected.get("date"),
                        # Só a leitura estruturada devolve estes dois.
                        "status": expected.get("status"),
                        "operation": expected.get("operation"),
                    },
                }
            )
        except (ValueError, TypeError) as exc:
            warnings.append(f"{label_path.name}: inválido ({exc})")
    return items, warnings


# ── Placar ──────────────────────────────────────────────────────────────────


def outcome_of_intent(intent: Any) -> str:
    """O que o usuário veria no fluxo atual, a partir do ``FinancialIntent``.

    Segue ``media_resolver._resolve_image`` e ``message_processor.handle_intent``:
    sem intent ou sem valor, o agente pede outra foto; intents de ação seguem o
    caminho delas; o resto vira lançamento com confirmação, e sem tipo o agente
    pergunta se é receita ou despesa.
    """
    if intent is None or intent.amount is None or intent.amount <= 0:
        return "not_receipt"
    kind = getattr(intent.intent, "value", intent.intent)
    if kind == "pay_invoice":
        return "pay_invoice"
    if kind == "settle_bill":
        return "settle_bill"
    if kind == "unsupported_movement":
        return "own_transfer"
    if kind not in ("create_transaction", "unknown", "confirmation_reply"):
        return "other"
    tx_type = getattr(intent.transaction_type, "value", intent.transaction_type)
    if tx_type == "expense":
        return "expense"
    if tx_type == "income":
        return "income"
    return "ask_direction"


def score(
    expected: dict,
    got_outcome: str,
    got_amount: float | None,
    got_date: str | None,
    reading: dict | None = None,
    *,
    structured: bool = False,
) -> dict:
    """Compara um caso. ``None`` em ``*_ok`` = não se aplica.

    ``status`` e ``operation`` só são medidos na leitura estruturada
    (``structured``); sem leitura (falha da API), contam como erro.
    """
    want = expected["outcome"]
    checks_fields = want not in ("not_receipt",)
    amount_ok = None
    if checks_fields and expected.get("amount") is not None:
        amount_ok = got_amount is not None and abs(got_amount - expected["amount"]) < 0.005
    date_ok = None
    if checks_fields and expected.get("date"):
        date_ok = got_date == expected["date"]

    def read_ok(field: str) -> bool | None:
        if not structured or not expected.get(field):
            return None
        return (reading or {}).get(field) == expected[field]

    return {
        "outcome_ok": got_outcome == want,
        # Graves: dinheiro no sentido errado, ou lançado quando não devia.
        "inverted": {want, got_outcome} == {"expense", "income"},
        "false_launch": want in MUST_NOT_LAUNCH and got_outcome in LAUNCHES,
        "amount_ok": amount_ok,
        "date_ok": date_ok,
        "status_ok": read_ok("status"),
        "operation_ok": read_ok("operation"),
    }


def _rate(values: list[bool | None]) -> tuple[int, int]:
    applicable = [v for v in values if v is not None]
    return sum(1 for v in applicable if v), len(applicable)


def _percentile(values: list[float], pct: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    index = min(len(ordered) - 1, max(0, round(pct / 100 * (len(ordered) - 1))))
    return ordered[index]


def summarize(results: list[dict], prices: tuple[float, float] | None = None) -> dict:
    def block(rows: list[dict]) -> dict:
        return {
            "n": len(rows),
            "outcome": _rate([r["outcome_ok"] for r in rows]),
            "amount": _rate([r["amount_ok"] for r in rows]),
            "date": _rate([r["date_ok"] for r in rows]),
            "status": _rate([r.get("status_ok") for r in rows]),
            "operation": _rate([r.get("operation_ok") for r in rows]),
        }

    def grouped(key: str) -> dict:
        keys = sorted({r[key] for r in results})
        return {k: block([r for r in results if r[key] == k]) for k in keys}

    latencies = [r["latency_ms"] for r in results if r.get("latency_ms") is not None]
    prompt = [r.get("prompt_tokens") or 0 for r in results]
    completion = [r.get("completion_tokens") or 0 for r in results]
    cost = None
    if prices is not None and results:
        total = sum(p * prices[0] + c * prices[1] for p, c in zip(prompt, completion)) / 1e6
        cost = {"total_usd": total, "per_image_usd": total / len(results)}

    return {
        "overall": block(results),
        "inverted": sum(1 for r in results if r["inverted"]),
        "false_launch": sum(1 for r in results if r["false_launch"]),
        "errors": sum(1 for r in results if r.get("error")),
        "by_group": grouped("group"),
        "by_bank": grouped("bank"),
        "tokens": {
            "prompt_avg": sum(prompt) / len(results) if results else 0,
            "completion_avg": sum(completion) / len(results) if results else 0,
        },
        "latency_ms": {
            "avg": sum(latencies) / len(latencies) if latencies else 0,
            "p95": _percentile(latencies, 95),
        },
        "cost": cost,
    }


# ── Execução ────────────────────────────────────────────────────────────────

#: Uso da chamada à OpenAI do caso em andamento (uma por task do asyncio).
_current_call: contextvars.ContextVar[dict | None] = contextvars.ContextVar(
    "eval_receipts_call", default=None
)


def _record_usage(provider: Any) -> None:
    """Envolve a chamada do provider para guardar tokens e erro de cada caso."""
    completions = provider._client.beta.chat.completions
    original = completions.parse

    async def parse(*args: Any, **kwargs: Any) -> Any:
        call = _current_call.get()
        try:
            completion = await original(*args, **kwargs)
        except Exception as exc:
            if call is not None:
                call["error"] = f"{type(exc).__name__}: {exc}"
            raise
        if call is not None and completion.usage is not None:
            call["prompt_tokens"] = completion.usage.prompt_tokens
            call["completion_tokens"] = completion.usage.completion_tokens
        return completion

    completions.parse = parse


def load_identity(folder: Path) -> dict:
    """``identity.json``: ``{"names": [...], "document": "..."}`` (ou ``documents``)."""
    path = folder / "identity.json"
    if not path.exists():
        return {"names": [], "documents": []}
    data = json.loads(path.read_text("utf-8"))
    documents = list(data.get("documents") or [])
    if data.get("document"):
        documents.append(data["document"])
    return {"names": list(data.get("names") or []), "documents": documents}


async def run_items(
    items: list[dict],
    context: dict,
    concurrency: int,
    reader: str = "structured",
    identity: dict | None = None,
) -> list[dict]:
    """Roda cada caso pelo leitor escolhido.

    ``structured`` é o da produção (plano 021): o modelo transcreve e o
    ``receipt_interpreter`` decide, com a identidade de ``identity.json``.
    ``legacy`` é a leitura antiga, em que o modelo decide tudo: a linha de base.
    """
    from src.services.intent_classifier import IntentClassifier
    from src.services.llm.openai_provider import OpenAiProvider
    from src.services.receipt_interpreter import Identity, to_intent

    provider = OpenAiProvider()
    _record_usage(provider)
    classifier = IntentClassifier(provider=provider)
    semaphore = asyncio.Semaphore(max(1, concurrency))
    structured = reader == "structured"
    who = Identity.from_api(identity)

    async def one(item: dict) -> dict:
        async with semaphore:
            call: dict = {}
            _current_call.set(call)
            item_context = dict(context)
            if item.get("today"):
                item_context["today"] = item["today"]
            content = item["image"].read_bytes()
            started = time.monotonic()
            reading = None
            if structured:
                read = await classifier.read_receipt(
                    content, item["mime"], item["caption"], item_context
                )
                reading = read.model_dump(mode="json") if read is not None else None
                if read is None:
                    got, intent = "not_receipt", None
                else:
                    result = to_intent(read, who, item["caption"], item_context)
                    got, intent = result.outcome, result.intent
            else:
                intent = await classifier.classify_image(
                    content, item["mime"], item["caption"], item_context
                )
                got = outcome_of_intent(intent)
            latency = (time.monotonic() - started) * 1000
            amount = intent.amount if intent is not None else None
            date = intent.transaction_date if intent is not None else None
            print(f"  {'✓' if got == item['expected']['outcome'] else '✗'} {item['name']}", flush=True)
            return {
                "name": item["name"],
                "bank": item["bank"],
                "group": item["group"],
                "expected": item["expected"],
                "got": {"outcome": got, "amount": amount, "date": date},
                **score(item["expected"], got, amount, date, reading, structured=structured),
                "latency_ms": latency,
                "prompt_tokens": call.get("prompt_tokens"),
                "completion_tokens": call.get("completion_tokens"),
                "error": call.get("error"),
                "reading": reading,
                "intent": intent.model_dump(mode="json") if intent is not None else None,
            }

    return list(await asyncio.gather(*(one(item) for item in items)))


# ── Saída ───────────────────────────────────────────────────────────────────


def _pct(pair: tuple[int, int]) -> str:
    ok, total = pair
    return f"{ok}/{total} ({ok / total:.0%})" if total else "—"


def render(summary: dict, results: list[dict], meta: dict) -> str:
    lines = [
        "",
        f"Leitor {meta.get('reader', 'structured')} · modelo {meta['model']} · "
        f"detalhe {meta['detail']} · {summary['overall']['n']} casos",
        "",
        f"  Resultado certo   {_pct(summary['overall']['outcome'])}",
        f"  Valor certo       {_pct(summary['overall']['amount'])}",
        f"  Data certa        {_pct(summary['overall']['date'])}",
    ]
    for label, key in (("Status certo", "status"), ("Operação certa", "operation")):
        if summary["overall"].get(key, (0, 0))[1]:
            lines.append(f"  {label.ljust(17)} {_pct(summary['overall'][key])}")
    lines += [
        f"  Sentido invertido {summary['inverted']}   (despesa ↔ receita; a meta é 0)",
        f"  Lançou indevido   {summary['false_launch']}   (não era comprovante ou era transferência própria)",
        f"  Falhas da API     {summary['errors']}",
        "",
        f"  Tokens por imagem {summary['tokens']['prompt_avg']:.0f} entrada · "
        f"{summary['tokens']['completion_avg']:.0f} saída",
        f"  Latência          média {summary['latency_ms']['avg']:.0f} ms · "
        f"p95 {summary['latency_ms']['p95']:.0f} ms",
    ]
    cost = summary["cost"]
    if cost is not None:
        lines.append(
            f"  Custo             US$ {cost['per_image_usd']:.5f} por imagem · "
            f"US$ {cost['total_usd']:.4f} no total"
        )
    else:
        lines.append("  Custo             informe --price-in e --price-out para este modelo")

    for title, key in (("Por grupo", "by_group"), ("Por banco", "by_bank")):
        lines += ["", f"{title}:"]
        width = max((len(k) for k in summary[key]), default=0)
        for name, block in summary[key].items():
            lines.append(
                f"  {name.ljust(width)}  resultado {_pct(block['outcome']):<14}"
                f" valor {_pct(block['amount']):<14} data {_pct(block['date'])}"
            )

    wrong = [
        r for r in results if not r["outcome_ok"] or r["amount_ok"] is False or r["date_ok"] is False
    ]
    if wrong:
        lines += ["", "Erros:"]
        for r in wrong:
            exp, got = r["expected"], r["got"]
            flags = [f for f in ("inverted", "false_launch") if r[f]]
            lines.append(
                f"  {r['name']}: esperado {exp['outcome']} {exp['amount']} {exp['date']} → "
                f"lido {got['outcome']} {got['amount']} {got['date']}"
                + (f"  [{', '.join(flags)}]" if flags else "")
                + (f"  erro: {r['error']}" if r.get("error") else "")
            )
    return "\n".join(lines)


def _slug(text: str) -> str:
    return re.sub(r"[^a-zA-Z0-9.-]+", "-", text).strip("-")


def _cmd_init(folder: Path) -> int:
    created = init_collection(folder)
    print(f"Coleção em {folder}")
    if created:
        print("Criados: " + ", ".join(created))
    else:
        print("Nada novo: todas as imagens já têm .json.")
    print("Preencha context.json com o catálogo real e o `expected` de cada .json.")
    return 0


def _cmd_run(folder: Path, args: argparse.Namespace) -> int:
    items, warnings = load_items(folder, only=args.only, group=args.group)
    for warning in warnings:
        print(f"aviso: {warning}")
    if not items:
        print("Nenhum caso rotulado para rodar.")
        return 1

    context_path = folder / "context.json"
    context = json.loads(context_path.read_text("utf-8")) if context_path.exists() else {}

    # `src.config` lê o `.env` do diretório atual: precisa ser o do agente.
    os.chdir(AGENTE)
    if str(AGENTE) not in sys.path:
        sys.path.insert(0, str(AGENTE))
    import logging

    logging.basicConfig(level=logging.ERROR)
    from src.config import settings

    if not settings.openai_api_key:
        print("OPENAI_API_KEY ausente no .env do agente.")
        return 1
    if args.model:
        settings.openai_vision_model = args.model
    if args.detail:
        settings.openai_vision_detail = args.detail
    model = settings.openai_vision_model or settings.openai_model
    detail = settings.openai_vision_detail or "auto"

    prices = PRICES.get(model)
    if args.price_in is not None and args.price_out is not None:
        prices = (args.price_in, args.price_out)

    reader = args.reader or (settings.receipt_reader or "structured").strip().lower()
    identity = load_identity(folder)
    if reader == "structured" and not identity["names"] and not identity["documents"]:
        print("aviso: identity.json vazio; a leitura vai decidir só pelos rótulos do comprovante.")

    print(f"Rodando {len(items)} casos, leitor {reader}, com {model} (detalhe {detail})…")
    results = asyncio.run(run_items(items, context, args.concurrency, reader, identity))
    meta = {
        "reader": reader,
        "model": model,
        "detail": detail,
        "ran_at": datetime.now().isoformat(timespec="seconds"),
        "only": args.only,
        "group": args.group,
        "prices_usd_per_1m": prices,
    }
    summary = summarize(results, prices)
    print(render(summary, results, meta))

    reports = folder / "reports"
    reports.mkdir(exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    label = f"-{_slug(args.label)}" if args.label else ""
    report = reports / f"{stamp}-{reader}-{_slug(model)}-{detail}{label}.json"
    report.write_text(
        json.dumps({"meta": meta, "summary": summary, "items": results}, ensure_ascii=False, indent=2),
        "utf-8",
    )
    print(f"\nRelatório: {report}")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    sub = parser.add_subparsers(dest="command", required=True)

    init = sub.add_parser("init", help="cria a coleção e um .json para cada imagem sem rótulo")
    init.add_argument("folder", nargs="?", type=Path, default=DEFAULT_COLLECTION)

    run = sub.add_parser("run", help="roda a coleção e mostra o placar")
    run.add_argument("folder", nargs="?", type=Path, default=DEFAULT_COLLECTION)
    run.add_argument(
        "--reader",
        choices=("structured", "legacy"),
        help="sobrescreve RECEIPT_READER; legacy = linha de base (o modelo decide tudo)",
    )
    run.add_argument("--model", help="sobrescreve OPENAI_VISION_MODEL")
    run.add_argument("--detail", choices=("low", "high", "auto"), help="sobrescreve OPENAI_VISION_DETAIL")
    run.add_argument("--only", help='filtro no nome do arquivo, ex.: "nubank-*"')
    run.add_argument("--group", help="só os casos deste grupo")
    run.add_argument("--concurrency", type=int, default=3)
    run.add_argument("--price-in", type=float, help="USD por 1M tokens de entrada")
    run.add_argument("--price-out", type=float, help="USD por 1M tokens de saída")
    run.add_argument("--label", help="sufixo no nome do relatório, ex.: baseline")

    args = parser.parse_args(argv)
    folder = args.folder.resolve()
    if args.command == "init":
        return _cmd_init(folder)
    if not folder.exists():
        print(f"Coleção não encontrada em {folder}. Rode `init` primeiro.")
        return 1
    return _cmd_run(folder, args)


if __name__ == "__main__":
    raise SystemExit(main())
