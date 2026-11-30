-- CreateTable
CREATE TABLE "email_change_revert_tokens" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "previous_email" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "email_change_revert_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "email_change_revert_tokens_token_hash_key" ON "email_change_revert_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "email_change_revert_tokens_user_id_idx" ON "email_change_revert_tokens"("user_id");

-- CreateIndex
CREATE INDEX "email_change_revert_tokens_expires_at_idx" ON "email_change_revert_tokens"("expires_at");

-- AddForeignKey
ALTER TABLE "email_change_revert_tokens" ADD CONSTRAINT "email_change_revert_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

