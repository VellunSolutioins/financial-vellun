"""Trava os prazos padrão do estado por telefone no Redis (plano 022, fase 3.4).

A exclusão de conta **não** limpa o Redis do agente: as chaves por telefone expiram
sozinhas, em segundos, minutos ou poucos dias, e ``group:`` é esvaziado pelo flusher
quando o grupo vence. Isso só é aceitável enquanto os prazos forem curtos. Se alguém
subir um deles, este teste falha e obriga a decidir de novo: documentar o novo prazo em
``docs/011-retencao-e-backups.md`` ou criar a purga por telefone.

Vale para os valores **padrão** do código; uma variável de ambiente no deploy não é vista
aqui (a doc avisa que, nesse caso, vale o valor novo).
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


def test_travas_por_telefone_expiram_em_no_maximo_um_dia():
    # `proc:lock:{telefone}` e `group:lock:{telefone}`.
    assert _padrao("processing_lock_ttl_seconds") <= UM_DIA
    assert _padrao("redis_lock_ttl_seconds") <= UM_DIA


def test_aviso_de_falha_ao_usuario_expira_em_no_maximo_um_dia():
    # `dlq:notified:{telefone}`.
    assert _padrao("dlq_user_notice_cooldown_seconds") <= UM_DIA


def test_agrupamento_de_mensagens_vence_em_30_segundos():
    # `group:{telefone}` não tem TTL no Redis: o flusher o esvazia quando o grupo vence.
    assert _padrao("message_buffer_max_age_seconds") <= 30
