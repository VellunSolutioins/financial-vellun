import type { Metadata } from 'next';
import { BILLING_POLICY, CONTACT_EMAIL, formatDays } from '@financial-vellun/shared';
import { COMPANY } from '@/components/marketing/company-info';
import { LegalPage, type LegalSection } from '@/components/marketing/legal-page';
import { fetchPublicPlans, planPriceLine, type PublicPlan } from '@/lib/public-plans';

export const metadata: Metadata = {
  title: 'Termos de Serviço — Zeloo',
  description:
    'Condições de uso, preços, renovação, cancelamento e reembolso da assinatura do Zeloo.',
};

/**
 * Regenera a página de tempos em tempos. Sem isto, se a API estivesse fora no
 * build, a versão sem preços ficaria congelada até o próximo deploy.
 *
 * **Tem de ser um número literal:** o Next lê esta exportação por análise
 * estática e recusa o build se ela vier de uma constante importada. Mantenha
 * igual ao `revalidate` do `fetch` em `lib/public-plans.ts`.
 */
export const revalidate = 3600;

/**
 * Prazos e preços não são digitados aqui: vêm de `BILLING_POLICY` (os mesmos
 * números que o sistema cumpre) e da lista de planos à venda. Mudar um deles
 * muda o texto junto.
 */
function buildSections(plans: PublicPlan[] | null): LegalSection[] {
  const { graceDays, refundWindowDays, priceChangeNoticeDays } = BILLING_POLICY;

  const pricing: LegalSection = plans
    ? {
        title: 'Planos, preço e pagamento',
        paragraphs: [
          'O Zeloo é pago por assinatura, com acesso completo ao aplicativo e ao WhatsApp. Os valores vigentes são:',
        ],
        items: plans.map(planPriceLine),
      }
    : {
        // API fora do ar: melhor não citar valor do que citar um velho.
        title: 'Planos, preço e pagamento',
        paragraphs: [
          'O Zeloo é pago por assinatura, com acesso completo ao aplicativo e ao WhatsApp. O valor de cada plano aparece na tela de contratação, antes do pagamento.',
        ],
      };

  return [
    {
      title: 'Quem somos',
      paragraphs: [
        `O Zeloo é oferecido por ${COMPANY.legalName}, CNPJ ${COMPANY.cnpj}, com sede em ${COMPANY.address}.`,
        `Para falar com a gente: ${CONTACT_EMAIL} ou ${COMPANY.phone}.`,
      ],
    },
    {
      title: 'Objeto',
      paragraphs: [
        'Estes termos regulam o uso do site e do aplicativo Zeloo, um serviço de controle financeiro com registro de lançamentos por mensagens no WhatsApp. Ao criar a conta, você declara que leu e aceita estes termos.',
      ],
    },
    {
      title: 'Uso do serviço',
      paragraphs: [
        'Para usar o serviço, você cria uma conta, informa dados verdadeiros e verifica o número de WhatsApp que será vinculado a ela. Você é responsável por manter a sua senha em sigilo e pelo que for registrado a partir do número verificado.',
        'O acesso às funcionalidades depende de uma assinatura ativa, contratada dentro do aplicativo.',
        'Você se compromete a utilizar o serviço de forma lícita, sem violar direitos de terceiros ou comprometer a segurança da plataforma.',
      ],
    },
    pricing,
    {
      title: 'Como a cobrança funciona',
      paragraphs: [
        'O pagamento é feito somente por cartão de crédito, em uma página segura do Asaas, nosso processador de pagamentos. Os dados do seu cartão são digitados lá e não passam pelos servidores do Zeloo.',
        'A primeira cobrança acontece no momento da contratação, e o acesso é liberado quando o pagamento é confirmado. Não há período de teste gratuito.',
        'A assinatura se renova automaticamente, no mesmo cartão, a cada mês (plano mensal) ou a cada ano (plano anual), até que você cancele. Você não precisa fazer nada para renovar.',
      ],
    },
    {
      title: 'Cancelamento',
      paragraphs: [
        'Você cancela quando quiser, sozinho, em Minha Conta, na área de Assinatura. Não há multa nem fidelidade.',
        'O cancelamento interrompe as próximas cobranças. Você continua com acesso até o fim do período que já pagou.',
      ],
    },
    {
      title: 'Arrependimento e reembolso',
      paragraphs: [
        `Você pode desistir da contratação em até ${formatDays(refundWindowDays)} corridos a partir do pagamento da primeira cobrança, sem dar explicações, e recebe de volta o valor integral. Esse é o direito de arrependimento previsto no Código de Defesa do Consumidor.`,
        `Você pode pedir na própria tela de Assinatura, ao cancelar, ou por e-mail, em ${CONTACT_EMAIL}, a partir do e-mail cadastrado na sua conta. O pedido pela tela vale para a primeira cobrança da sua conta; nos outros casos, peça por e-mail. Quando o estorno é concluído, a assinatura é cancelada e o acesso termina.`,
        'O reembolso é feito no mesmo cartão usado na compra. O prazo para o valor aparecer na fatura depende da operadora do cartão.',
        'Depois desse prazo, não há reembolso proporcional do período já pago: você pode cancelar e continuar usando até o fim dele.',
        'Se você for cobrado por engano, ou cobrado de novo depois de cancelar, devolvemos o valor. Escreva para o e-mail acima.',
      ],
    },
    {
      title: 'Falha no pagamento',
      paragraphs: [
        `Se uma cobrança for recusada, por exemplo por cartão vencido ou sem limite, você tem ${formatDays(graceDays)} para regularizar sem perder o acesso. Depois desse prazo, o acesso fica suspenso até o pagamento ser feito. A suspensão não apaga os seus lançamentos.`,
        'Se você contestar uma cobrança diretamente com o banco ou a operadora do cartão (chargeback), o acesso pode ser suspenso enquanto a contestação estiver em análise. Para resolver qualquer cobrança, prefira falar antes com a gente.',
      ],
    },
    {
      title: 'Mudança de preço',
      paragraphs: [
        'O valor da sua assinatura é o que você contratou e não muda enquanto ela estiver ativa. Quando alteramos o preço de um plano, a mudança vale para novas contratações.',
        `Se um dia precisarmos reajustar o valor de quem já assina, avisaremos com pelo menos ${formatDays(priceChangeNoticeDays)} de antecedência, por e-mail ou no aplicativo. O novo valor só vale a partir da renovação seguinte a esse prazo, e você pode cancelar antes dela sem pagar a diferença.`,
      ],
    },
    {
      title: 'Propriedade intelectual',
      paragraphs: [
        'Conteúdos, marcas, textos e materiais do Zeloo são protegidos por direitos de propriedade intelectual e não podem ser reproduzidos sem autorização.',
      ],
    },
    {
      title: 'Limitação de responsabilidade',
      paragraphs: [
        'O Zeloo é uma ferramenta de organização e não presta consultoria financeira, contábil ou de investimentos.',
        'As mensagens e os comprovantes que você envia são interpretados de forma automatizada, e o resultado pode conter erros. Confira os lançamentos no aplicativo e corrija o que for necessário.',
        'O Zeloo não se responsabiliza por indisponibilidades temporárias, por falhas de conexão ou de serviços de terceiros, como o WhatsApp, nem pelo uso inadequado da sua conta por terceiros. Isso não afasta a responsabilidade que a lei atribui ao fornecedor.',
      ],
    },
    {
      title: 'Encerramento da conta',
      paragraphs: [
        `Você pode excluir a sua conta a qualquer momento, sozinho, em Minha Conta, na área "Privacidade e dados". Se não conseguir entrar, peça por e-mail, em ${CONTACT_EMAIL}, a partir do e-mail cadastrado.`,
        `A exclusão cancela a assinatura na hora, sem novas cobranças, e não devolve o que sobrar do período já pago. Se você quer desistir da compra dentro dos ${formatDays(refundWindowDays)} de arrependimento, peça o reembolso antes de excluir.`,
        'Como os seus dados são tratados depois da exclusão está descrito na Política de Privacidade.',
        'Podemos suspender ou encerrar contas usadas para fraude, para violar a lei ou para comprometer a segurança do serviço.',
      ],
    },
    {
      title: 'Alterações dos termos',
      paragraphs: [
        'Estes termos podem ser atualizados. A versão vigente é sempre a publicada nesta página, com a data da última atualização no topo. Mudanças que afetem preço, cobrança ou cancelamento serão avisadas com antecedência, e você pode cancelar se não concordar.',
      ],
    },
    {
      title: 'Lei aplicável e foro',
      paragraphs: [
        'Estes termos seguem as leis do Brasil. Qualquer disputa pode ser levada ao foro do domicílio do consumidor.',
      ],
    },
    {
      title: 'Contato',
      paragraphs: [
        `Dúvidas, reclamações, pedidos de cancelamento com ajuda ou de reembolso: ${CONTACT_EMAIL}.`,
      ],
    },
  ];
}

export default async function TermosPage() {
  const plans = await fetchPublicPlans();
  return (
    <LegalPage
      title="Termos de Serviço"
      updatedAt="15 de dezembro de 2026"
      sections={buildSections(plans)}
    />
  );
}
