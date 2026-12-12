"""Trava os prazos do estado por telefone no Redis (plano 022, fase 3.4).

A exclusão de conta **não** limpa o Redis do agente: ``conv:``, ``quota:ai:`` e
``job:reply:`` expiram sozinhos, em horas ou poucos dias, e ``group:`` é esvaziado em
segundos pelo flusher. Isso só é aceitável enquanto os prazos forem curtos. Se alguém
subir um deles, este teste falha e obriga a decidir de novo: documentar o novo prazo
em ``docs/011-retencao-e-backups.md`` ou criar a purga por telefone.
"""

from __future__ import annotations

from src.config import Settings
from src.services.usage_limiter import _KEY_TTL_SECONDS

UM_DIA = 24 * 60 * 60


def _padrao(campo: str):
    return Settings.model_fields[campo].default


def test_conversa_expira_em_no_maximo_um_dia():
    assert _padrao("conversation_state_ttl_seconds") <= UM_DIA


def test_resposta_guardada_do_job_expira_em_no_maximo_dois_dias():
    # `job:reply:{jobId}` guarda o texto da resposta enviada ao cliente.
    assert _padrao("job_dedupe_ttl_seconds") <= 2 * UM_DIA


def test_contador_de_cota_expira_em_no_maximo_dois_dias():
    assert _KEY_TTL_SECONDS <= 2 * UM_DIA


def test_agrupamento_de_mensagens_tem_teto_de_idade_de_um_minuto():
    # `group:{phone}` não tem TTL no Redis: quem o esvazia é o flusher, quando o grupo vence.
    assert _padrao("message_buffer_max_age_seconds") <= 60
