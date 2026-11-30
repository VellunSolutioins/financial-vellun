-- Índices para a limpeza diária das sessões encerradas (SessionRetentionService,
-- docs/011-retencao-e-backups.md): o job apaga as sessões vencidas ou revogadas
-- há mais de 30 dias, e sem índice cada execução varreria a tabela inteira.

-- CreateIndex
CREATE INDEX "user_sessions_expires_at_idx" ON "user_sessions"("expires_at");

-- CreateIndex
CREATE INDEX "user_sessions_revoked_at_idx" ON "user_sessions"("revoked_at");
