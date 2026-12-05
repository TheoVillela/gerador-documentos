import { describe, expect, it } from 'vitest';
import {
  parseOrderSummary,
  parseTemplateDirectory,
  readTokenFromHash,
} from '../../../src/components/order/fragment';
import { servedPath } from '../../../src/components/seo';
import { generateToken } from '../../../src/domain/token';
import { templates } from '../../../src/templates';

describe('readTokenFromHash', () => {
  it('lê um token gerado de verdade', () => {
    const token = generateToken();

    expect(readTokenFromHash(`#${token}`)).toBe(token);
  });

  it('aceita o fragmento sem o "#"', () => {
    const token = generateToken();

    expect(readTokenFromHash(token)).toBe(token);
  });

  it.each([
    ['vazio', ''],
    ['só #', '#'],
    ['curto (42)', `#${'A'.repeat(42)}`],
    ['longo (44)', `#${'A'.repeat(44)}`],
    ['caractere fora do base64url', `#${'A'.repeat(42)}+`],
    ['com padding', `#${'A'.repeat(42)}=`],
    ['com parâmetro extra', `#${'A'.repeat(43)}&x=1`],
    ['dois #', `##${'A'.repeat(43)}`],
    ['espaço', `# ${'A'.repeat(43)}`],
    ['espaço no fim', `#${'A'.repeat(43)} `],
    ['quebra de linha no fim', `#${'A'.repeat(43)}\n`],
    ['com query depois', `#${'A'.repeat(43)}?x=1`],
    ['com outro # depois', `#${'A'.repeat(43)}#`],
    ['%-encoding de letras', `#${'%41'.repeat(43)}`],
    ['# codificado (%23) no começo', `#%23${'A'.repeat(43)}`],
    ['letra de largura total (parece A)', `#${'A'.repeat(42)}Ａ`],
    ['cirílico (parece A)', `#${'A'.repeat(42)}А`],
    ['token repetido', `#${'A'.repeat(86)}`],
  ])('%s → null', (_, hash) => {
    expect(readTokenFromHash(hash)).toBeNull();
  });

  it('aceita "-" e "_" (alfabeto base64url)', () => {
    const token = `${'-'.repeat(21)}${'_'.repeat(22)}`;

    expect(readTokenFromHash(`#${token}`)).toBe(token);
  });

  it('nunca lança, qualquer que seja o fragmento (propriedade)', () => {
    const pedacos = ['#', '%', '%2', '%ZZ', '\uD800', 'A'.repeat(43), '&', '=', ' ', '😀', ''];
    for (const a of pedacos) {
      for (const b of pedacos) {
        for (const c of pedacos) {
          expect(() => readTokenFromHash(a + b + c)).not.toThrow();
        }
      }
    }
  });

  it('o resultado é sempre null ou um token de 43 caracteres base64url (propriedade)', () => {
    const token = generateToken();
    const candidatos = [token, `#${token}`, `#${token.slice(1)}`, `#${token}x`, `#x${token}`];

    for (const hash of candidatos) {
      const lido = readTokenFromHash(hash);
      if (lido !== null) expect(lido).toMatch(/^[A-Za-z0-9_-]{43}$/);
    }
  });
});

describe('parseOrderSummary', () => {
  const body = {
    status: 'draft',
    templateId: 'recibo',
    templateVersion: 1,
    priceCents: 990,
    expiresAt: '2027-01-02T00:00:00.000Z',
  };

  it('pega só o que a tela usa', () => {
    expect(parseOrderSummary(body)).toEqual({
      status: 'draft',
      templateId: 'recibo',
      priceCents: 990,
      expiresAt: new Date('2027-01-02T00:00:00.000Z'),
    });
  });

  it.each([
    ['ausente', undefined],
    ['número', 123],
    ['data inválida', 'amanhã'],
  ])('expiresAt %s: resumo continua válido, prazo null', (_, expiresAt) => {
    expect(parseOrderSummary({ ...body, expiresAt })).toMatchObject({
      status: 'draft',
      expiresAt: null,
    });
  });

  it.each([
    ['null', null],
    ['texto', 'x'],
    ['sem status', { ...body, status: undefined }],
    ['templateId número', { ...body, templateId: 1 }],
    ['preço em texto', { ...body, priceCents: '990' }],
    ['preço negativo', { ...body, priceCents: -1 }],
    ['preço fracionado', { ...body, priceCents: 9.9 }],
  ])('%s → null', (_, input) => {
    expect(parseOrderSummary(input)).toBeNull();
  });
});

describe('parseTemplateDirectory', () => {
  it('lê nome e caminho de cada documento', () => {
    const json = JSON.stringify({ recibo: { name: 'Recibo de pagamento', path: '/recibo' } });

    expect(parseTemplateDirectory(json)).toEqual({
      recibo: { name: 'Recibo de pagamento', path: '/recibo' },
    });
  });

  it.each([
    ['URL de outro site', '//evil.example'],
    ['javascript:', 'javascript:alert(1)'],
    ['absoluta', 'https://evil.example/recibo'],
    ['com query', '/recibo?x=1'],
    ['com dois segmentos', '/recibo/outro'],
    ['com barra dupla', '/recibo//'],
  ])('descarta caminho que não é local (%s)', (_, path) => {
    const json = JSON.stringify({ recibo: { name: 'Recibo', path } });

    expect(parseTemplateDirectory(json)).toEqual({});
  });

  it('aceita o caminho com barra final, como as páginas são servidas', () => {
    const json = JSON.stringify({ recibo: { name: 'Recibo', path: '/recibo/' } });

    expect(parseTemplateDirectory(json)).toEqual({ recibo: { name: 'Recibo', path: '/recibo/' } });
  });

  // Regressão: o /pedido embute servedPath('/<id>'); se o parser recusar esse formato, o
  // diretório sai vazio e o "Corrigir dados" some sem erro nenhum.
  it('aceita o caminho de cada documento do registro, como o /pedido embute', () => {
    const entries = templates
      .list()
      .map((t) => [t.meta.id, { name: t.meta.name, path: servedPath(`/${t.meta.id}`) }]);
    const json = JSON.stringify(Object.fromEntries(entries));

    expect(Object.keys(parseTemplateDirectory(json))).toEqual(entries.map(([id]) => id));
  });

  it.each([undefined, '', 'não é json', '[]', 'null', '{"recibo": 1}'])(
    'entrada malformada %j → vazio',
    (json) => {
      expect(parseTemplateDirectory(json)).toEqual({});
    },
  );
});
