import { BILLING_POLICY, formatDays } from '@financial-vellun/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { refundDaysLeftText } from '@/lib/billing';

/** Botões com rótulo longo: quebram a linha em telas estreitas em vez de estourar. */
const WRAPPING = 'h-auto min-h-10 w-full whitespace-normal py-2';

/**
 * Cancelamento de quem ainda está no prazo de arrependimento e pode receber o
 * valor de volta pela própria tela: as duas saídas lado a lado, cada uma dizendo
 * o que acontece com o dinheiro e com o acesso.
 */
export function CancelSubscriptionDialog({
  open,
  daysLeft,
  onClose,
  onChoose,
}: {
  open: boolean;
  daysLeft: number;
  onClose: () => void;
  onChoose: (refund: boolean) => void;
}) {
  return (
    <Dialog open={open} onClose={onClose} title="Cancelar assinatura">
      <div className="space-y-4 text-sm">
        <p className="text-muted-foreground">
          Você está dentro do prazo de arrependimento de{' '}
          {formatDays(BILLING_POLICY.refundWindowDays)} ({refundDaysLeftText(daysLeft)}). Como quer
          cancelar?
        </p>

        <div className="space-y-2 rounded-md border border-input p-3">
          <Button variant="destructive" className={WRAPPING} onClick={() => onChoose(true)}>
            Cancelar e receber o dinheiro de volta
          </Button>
          <p className="text-muted-foreground">
            Devolvemos o valor integral no mesmo cartão. O acesso termina quando o estorno for
            concluído. Vale uma vez por conta.
          </p>
        </div>

        <div className="space-y-2 rounded-md border border-input p-3">
          <Button variant="outline" className={WRAPPING} onClick={() => onChoose(false)}>
            Só cancelar
          </Button>
          <p className="text-muted-foreground">
            Você usa até o fim do período já pago e não recebe o valor de volta agora.
          </p>
        </div>

        <Button variant="ghost" className="w-full" onClick={onClose}>
          Voltar
        </Button>
      </div>
    </Dialog>
  );
}
