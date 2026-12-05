import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { documentPageProps } from '../../../src/components/document-pages';
import { amountInWords } from '../../../src/domain/format/amount-in-words';
import type { FieldMeta } from '../../../src/domain/validation/fields';
import { templates } from '../../../src/templates';
import {
  ADJUSTMENT_INDEXES,
  fields as aluguelFields,
} from '../../../src/templates/contrato-de-aluguel/schema';
import { declaracaoDeResidencia } from '../../../src/templates/declaracao-de-residencia';
import {
  declaracaoText,
  type DeclaracaoDeResidenciaData,
} from '../../../src/templates/declaracao-de-residencia/render';
import {
  FAQ_MAX,
  FAQ_MIN,
  pageContents,
  type DocumentPageContent,
} from '../../../src/templates/pages';
import { prestacaoDeServicos } from '../../../src/templates/prestacao-de-servicos';
import {
  prestacaoDeServicosText,
  type PrestacaoDeServicosData,
} from '../../../src/templates/prestacao-de-servicos/render';
import {
  MAX_SERVICE_LINES,
  PAYMENT_SCHEDULES,
  fields as prestacaoFields,
} from '../../../src/templates/prestacao-de-servicos/schema';
import { recibo } from '../../../src/templates/recibo';
import { reciboParagraphs, type ReciboData } from '../../../src/templates/recibo/render';
import { PAYMENT_METHODS } from '../../../src/templates/recibo/schema';
import { CPF_A, CPF_B } from '../helpers/template-pdf';

/** Todo o texto visível de uma página de documento. */
const allText = (page: DocumentPageContent): string[] => [
  page.intro,
  ...page.purpose,
  ...page.whenToUse,
  ...page.youWillNeed,
  ...page.faq.flatMap((f) => [f.question, f.answer]),
];

/**
 * Texto de venda que não pode aparecer: números inventados (avaliação, contagem de
 * clientes/documentos) e promessa jurídica. Travessão e meia-risca também ficam de fora (estilo do site).
 */
const FORBIDDEN: readonly RegExp[] = [
  /\d[\d.,]*\s*(mil|milh(ão|ões))\b/i,
  /\bmilhares\b/i,
  /avalia(ç|c)(ão|ões)/i,
  /\bestrelas?\b/i,
  /documentos? gerados?/i,
  /\bgarantid[oa]s?\b/i,
  /\b100\s*%/,
  /sem (precisar de )?advogado/i,
  /não precisa de advogado/i,
  /válid[oa]s? em qualquer/i,
  /válid[oa]s? como/i,
  // Travessão e meia-risca: o site usa vírgula, ponto ou dois-pontos.
  /—/,
  /–/,
];

describe('registro de páginas', () => {
  it('todo documento do registro tem página, e nenhuma página sobra', () => {
    expect(pageContents.map((p) => p.templateId).sort()).toEqual(
      templates
        .list()
        .map((t) => t.meta.id)
        .sort(),
    );
  });

  it.each(pageContents.map((p) => [p.templateId, p] as const))(
    '%s: todas as seções preenchidas e de %d a %d perguntas',
    (_id, page) => {
      expect(page.intro.trim()).not.toBe('');
      expect(page.purpose.length).toBeGreaterThan(0);
      expect(page.whenToUse.length).toBeGreaterThan(0);
      expect(page.youWillNeed.length).toBeGreaterThan(0);
      expect(page.faq.length).toBeGreaterThanOrEqual(FAQ_MIN);
      expect(page.faq.length).toBeLessThanOrEqual(FAQ_MAX);
      for (const text of allText(page)) expect(text.trim()).not.toBe('');
    },
  );

  it.each(pageContents.map((p) => [p.templateId, p] as const))(
    '%s: nenhum texto proibido (número inventado, promessa jurídica, travessão)',
    (_id, page) => {
      for (const text of allText(page)) {
        for (const pattern of FORBIDDEN) expect(text, text).not.toMatch(pattern);
      }
    },
  );

  it('a lista de proibidos pega os casos que deveria', () => {
    const bad = [
      'Mais de 10 mil documentos',
      'Milhares de pessoas usam',
      'Nota 4,9 em avaliações',
      '5 estrelas',
      '12.000 documentos gerados',
      'Resultado garantido',
      '100% válido',
      'Faça sem advogado',
      'Não precisa de advogado',
      'Válido em qualquer cartório',
      'Contrato — pronto',
      'Contrato – pronto',
      'Válida como comprovante',
    ];
    for (const text of bad)
      expect(
        FORBIDDEN.some((p) => p.test(text)),
        text,
      ).toBe(true);
  });

  it('nenhuma pergunta repetida na mesma página', () => {
    for (const page of pageContents) {
      const questions = page.faq.map((f) => f.question);
      expect(new Set(questions).size).toBe(questions.length);
    }
  });

  it('a página do documento diz que é um modelo e aponta para os termos de uso', () => {
    const source = readFileSync(resolve(__dirname, '../../../src/pages/[doc].astro'), 'utf8');

    expect(source).toContain('Este é um modelo pronto');
    expect(source).toContain('href="/termos/#aviso-juridico"');
  });
});

describe('título, descrição e nome de cada documento (o que aparece na busca)', () => {
  it.each(templates.list().map((t) => [t.meta.id, t] as const))(
    '%s: nenhum texto proibido no nome, na descrição e no título/descrição de SEO',
    (_id, template) => {
      const props = documentPageProps(template);
      const texts = [props.name, props.description, props.seoTitle, props.seoDescription];

      for (const text of texts) {
        for (const pattern of FORBIDDEN) expect(text, text).not.toMatch(pattern);
      }
    },
  );
});

/** Texto inteiro da página de um documento, numa string só. */
const pageText = (id: string): string => {
  const page = pageContents.find((p) => p.templateId === id);
  if (!page) throw new Error(`page not found: ${id}`);
  return allText(page).join(' ');
};

/** Limites de um campo inteiro do schema (o que o formulário aceita de fato). */
function integerRange(
  fields: readonly { name: string; meta: FieldMeta }[],
  name: string,
): { min: number; max: number } {
  const meta = fields.find((f) => f.name === name)?.meta;
  if (meta?.kind !== 'integer') throw new Error(`integer field not found: ${name}`);
  return { min: meta.min, max: meta.max };
}

/** Rótulo como aparece numa frase: "Transferência bancária" → "transferência bancária". */
const inSentence = (label: string) => label.toLocaleLowerCase('pt-BR');

describe('o texto da página só afirma o que o documento faz (conferido no schema e no render)', () => {
  describe('recibo', () => {
    const data = (): ReciboData =>
      recibo.schema.parse({
        payerName: 'Fulano de Tal Exemplo',
        receiverName: 'Beltrana Exemplo da Silva',
        receiverDocument: CPF_B,
        amount: 150_000,
        description: 'aluguel de dezembro de 2026',
        paymentMethod: 'pix',
        city: 'São Paulo',
        date: '2026-12-03',
      }) as ReciboData;

    it('diz "por extenso" e o recibo traz mesmo o valor por extenso', () => {
      expect(pageText('recibo')).toContain('por extenso');
      expect(reciboParagraphs(data()).join(' ')).toContain(amountInWords(150_000));
    });

    it('lista exatamente as formas de pagamento que o formulário oferece', () => {
      const text = inSentence(pageText('recibo'));

      for (const { label } of PAYMENT_METHODS) expect(text, label).toContain(inSentence(label));
    });
  });

  describe('contrato de aluguel', () => {
    it('cita todos os índices de reajuste do formulário', () => {
      const text = pageText('contrato-de-aluguel');

      for (const { label } of ADJUSTMENT_INDEXES) {
        const shortName = label.split(' (')[0] ?? label;
        expect(text, shortName).toContain(shortName);
      }
    });

    it('a multa "de 0 a 3 aluguéis" é o limite do campo', () => {
      const { min, max } = integerRange(aluguelFields, 'penaltyRents');

      expect(pageText('contrato-de-aluguel')).toContain(`de ${min} a ${max} aluguéis`);
    });

    it('a caução "de 1 a 3 aluguéis" é o limite do campo', () => {
      const { min, max } = integerRange(aluguelFields, 'depositRents');

      expect(pageText('contrato-de-aluguel')).toContain(`de ${min} a ${max} aluguéis`);
    });
  });

  describe('prestação de serviços', () => {
    it('o prazo "até 48 meses" é o máximo do campo', () => {
      const { max } = integerRange(prestacaoFields, 'termMonths');

      expect(pageText('prestacao-de-servicos')).toContain(`até ${max}`);
    });

    it('a descrição "até 20 linhas" é o teto do schema', () => {
      expect(pageText('prestacao-de-servicos')).toContain(`até ${MAX_SERVICE_LINES} linhas`);
    });

    it('fala em três formas de pagamento e o formulário tem três', () => {
      expect(PAYMENT_SCHEDULES).toHaveLength(3);
      expect(pageText('prestacao-de-servicos')).toContain('Três:');
    });

    it('diz que o valor sai por extenso e o contrato traz mesmo o extenso', () => {
      const data = prestacaoDeServicos.schema.parse({
        clientName: 'Fulano de Tal Exemplo',
        clientDocument: CPF_A,
        providerName: 'Beltrana Exemplo da Silva',
        providerDocument: CPF_B,
        serviceDescription: 'Manutenção elétrica preventiva.',
        termMonths: 6,
        startDate: '2027-01-04',
        paymentSchedule: 'mensal',
        amount: 180_000,
        dueDay: 10,
        city: 'Belo Horizonte',
        signDate: '2026-12-20',
      }) as PrestacaoDeServicosData;
      const contract = prestacaoDeServicosText(data)
        .clauses.flatMap((c) => c.paragraphs)
        .join(' ');

      expect(pageText('prestacao-de-servicos')).toContain('por extenso');
      expect(contract).toContain(amountInWords(180_000));
    });
  });

  describe('declaração de residência', () => {
    const input = {
      declarantName: 'Fulano de Tal Exemplo',
      declarantCpf: CPF_A,
      address: 'Rua das Flores, 123, Jardim Exemplo, São Paulo/SP',
      cep: '01310-100',
      city: 'São Paulo',
      date: '2026-12-03',
    };
    const declaration = (extra: Record<string, unknown>) =>
      declaracaoText(
        declaracaoDeResidencia.schema.parse({ ...input, ...extra }) as DeclaracaoDeResidenciaData,
      ).declaration.join(' ');

    it('sem finalidade, o texto diz "para os devidos fins", como a página promete', () => {
      expect(pageText('declaracao-de-residencia')).toContain('para os devidos fins');
      expect(declaration({})).toContain('para os devidos fins');
    });

    it('com finalidade, o texto diz "para fins de", como a página promete', () => {
      expect(pageText('declaracao-de-residencia')).toContain('para fins de');
      expect(declaration({ purpose: 'abertura de conta bancária' })).toContain(
        'para fins de abertura de conta bancária',
      );
    });

    it('cita a Lei nº 7.115/1983, como a página diz', () => {
      expect(pageText('declaracao-de-residencia')).toContain('Lei nº 7.115/1983');
      expect(declaration({})).toContain('Lei nº 7.115/1983');
    });
  });
});
