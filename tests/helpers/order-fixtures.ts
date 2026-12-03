import type { CaptchaResult, CaptchaVerifier } from '../../src/domain/ports';
import type { DocumentTemplate } from '../../src/domain/templates';
import { recibo } from '../../src/templates/recibo';
import { createRegistry } from '../../src/templates/registry';

/*
 * Dados fictícios: nomes, cidade e descrição inventados; CPFs com dígito
 * verificador válido, mas sem relação com pessoas reais.
 * Os textos têm um marcador ("zzq") para os testes de log procurarem por eles.
 */
export const CPF_PAGADOR_MASCARA = '529.982.247-25';
export const CPF_PAGADOR_DIGITOS = '52998224725';
export const CPF_RECEBEDOR_MASCARA = '111.444.777-35';
export const CPF_RECEBEDOR_DIGITOS = '11144477735';

/** Formulário do recibo como sai do navegador (CPF com máscara). */
export function reciboFormData(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    payerName: 'Zzqpagador Ficticio Exemplo',
    payerDocument: CPF_PAGADOR_MASCARA,
    receiverName: 'Zzqrecebedora Inventada Silva',
    receiverDocument: CPF_RECEBEDOR_MASCARA,
    amount: 150_000,
    description: 'aluguel zzqdescricao da Rua Imaginaria, 123',
    paymentMethod: 'pix',
    city: 'Zzqcidade',
    date: '2026-12-03',
    ...overrides,
  };
}

/** Valores do formulário que nunca podem aparecer em log nem em resposta. */
export const MARCADORES_PESSOAIS = [
  'Zzqpagador',
  'Zzqrecebedora',
  'zzqdescricao',
  'Zzqcidade',
  CPF_PAGADOR_MASCARA,
  CPF_PAGADOR_DIGITOS,
  CPF_RECEBEDOR_MASCARA,
  CPF_RECEBEDOR_DIGITOS,
];

/** Versão 2 do recibo, com outro preço: para provar que o pedido usa a ÚLTIMA versão. */
export const reciboV2: DocumentTemplate = {
  ...recibo,
  meta: { ...recibo.meta, version: recibo.meta.version + 1, priceCents: 1990 },
};

/** Catálogo com o recibo v1 e v2 (latest = v2). */
export function catalogoComDuasVersoes() {
  return createRegistry([recibo, reciboV2]);
}

/** Captcha falso: devolve o resultado configurado e registra as chamadas. */
export class FakeCaptcha implements CaptchaVerifier {
  readonly calls: { token: string; remoteIp: string | null; expectedAction: string }[] = [];

  constructor(public result: CaptchaResult = 'ok') {}

  async verify(
    token: string,
    remoteIp: string | null,
    expectedAction: string,
  ): Promise<CaptchaResult> {
    this.calls.push({ token, remoteIp, expectedAction });
    return this.result;
  }
}
