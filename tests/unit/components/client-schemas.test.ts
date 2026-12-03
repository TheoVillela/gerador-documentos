/**
 * O formulário no navegador valida com o MESMO schema do servidor. Estes testes
 * provam a equivalência para cada documento registrado e que o caminho do
 * navegador não puxa o PDF (render.ts / pdf-lib) para o bundle.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { clientSchemaIds, loadClientSchema } from '../../../src/components/form/schemas';
import type { FieldMeta } from '../../../src/domain/validation/fields';
import { templates } from '../../../src/templates';

/** Um valor plausível por tipo (CPF/CNPJ fictícios com dígito válido). */
function sample(field: FieldMeta, variant: number): unknown {
  switch (field.kind) {
    case 'text':
    case 'textarea':
      return 'Texto ficticio';
    case 'cpf':
      return '529.982.247-25';
    case 'cnpj':
      return '11.222.333/0001-81';
    case 'cpfOrCnpj':
      return variant % 2 === 0 ? '529.982.247-25' : '11.222.333/0001-81';
    case 'cep':
      return '01310-100';
    case 'money':
      return field.minCents;
    case 'date':
      return field.min ?? '2026-12-03';
    case 'integer':
      return field.min;
    case 'select':
      return field.options[variant % field.options.length]?.value;
  }
}

/** Entradas que exercitam campos e as regras entre campos (`check`). */
function inputsFor(fields: readonly FieldMeta[]): unknown[] {
  const inputs: unknown[] = [{}, null, 'x', { inventado: 1 }];
  for (let variant = 0; variant < 6; variant++) {
    const full = Object.fromEntries(fields.map((f) => [f.name, sample(f, variant)]));
    inputs.push(full);
    // Sem cada opcional e sem cada obrigatório, um de cada vez.
    for (const f of fields) {
      const rest = Object.fromEntries(Object.entries(full).filter(([k]) => k !== f.name));
      inputs.push(rest);
    }
  }
  return inputs;
}

const fieldValue = (input: unknown, name: string): unknown =>
  typeof input === 'object' && input !== null
    ? Object.getOwnPropertyDescriptor(input, name)?.value
    : undefined;

const issuesOf = (result: { success: boolean; error?: { issues: unknown[] } }) =>
  result.success ? [] : (result.error?.issues ?? []);

describe('schema do navegador × schema do servidor', () => {
  it('todo documento registrado tem schema.ts para o navegador', () => {
    const ids = new Set(clientSchemaIds());
    for (const t of templates.list()) expect(ids).toContain(t.meta.id);
  });

  it('documento desconhecido → null', async () => {
    expect(await loadClientSchema('nao-existe')).toBeNull();
  });

  for (const template of templates.list()) {
    it(`${template.meta.id}: mesmos resultados e mensagens nas mesmas entradas`, async () => {
      const client = await loadClientSchema(template.meta.id);
      if (!client) throw new Error('sem schema no navegador');

      for (const input of inputsFor(template.fields.map((f) => f.meta))) {
        const a = client.safeParse(input);
        const b = template.schema.safeParse(input);
        expect(a.success).toBe(b.success);
        expect(issuesOf(a)).toEqual(issuesOf(b));
        if (a.success && b.success) expect(a.data).toEqual(b.data);
      }
    });
  }

  it('as regras entre campos (check) também rodam no navegador', async () => {
    // Pelo menos uma entrada de algum documento com check tem que falhar SÓ pelo check
    // (todos os campos válidos sozinhos), senão o teste acima não provaria nada sobre o check.
    let checkOnlyFailures = 0;
    for (const template of templates.list()) {
      const client = await loadClientSchema(template.meta.id);
      if (!client) continue;
      for (const input of inputsFor(template.fields.map((f) => f.meta))) {
        const result = client.safeParse(input);
        if (!result.success && result.error.issues.every((i) => i.code === 'custom')) {
          const fieldsOk = template.fields.every(
            (f) => f.schema.safeParse(fieldValue(input, f.name)).success,
          );
          if (fieldsOk) checkOnlyFailures++;
        }
      }
    }
    expect(checkOnlyFailures).toBeGreaterThan(0);
  });
});

describe('bundle do navegador sem PDF', () => {
  const root = resolve(__dirname, '../../../src');
  const FORBIDDEN = [
    /(^|\/)render(\.ts)?$/,
    /^pdf-lib/,
    /(^|\/)domain\/pdf(\/|$)/,
    /(^|\/)templates(\/index)?$/,
  ];

  /** Segue os imports relativos (estáticos) a partir de um arquivo; devolve todos os especificadores. */
  function importGraph(entry: string): Set<string> {
    const seen = new Set<string>();
    const specifiers = new Set<string>();
    const visit = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      const source = readFileSync(file, 'utf-8');
      for (const match of source.matchAll(
        /^\s*(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]/gm,
      )) {
        const spec = match[1];
        // `import type` some no build: não entra no bundle.
        if (/^\s*import\s+type\s/.test(match[0])) continue;
        specifiers.add(spec);
        if (spec.startsWith('.')) {
          const target = resolve(dirname(file), spec);
          visit(target.endsWith('.ts') ? target : `${target}.ts`);
        }
      }
    };
    visit(entry);
    return specifiers;
  }

  it.each(templates.list().map((t) => t.meta.id))(
    '%s/schema.ts não importa render nem pdf-lib',
    (id) => {
      const specs = [...importGraph(resolve(root, `templates/${id}/schema.ts`))];

      for (const spec of specs) {
        for (const forbidden of FORBIDDEN) expect(spec).not.toMatch(forbidden);
      }
    },
  );

  it('o grafo de imports é seguido de verdade (sanidade do teste acima)', () => {
    const specs = importGraph(resolve(root, 'templates/recibo/schema.ts'));

    expect(specs).toContain('../../domain/validation/fields');
    expect(specs).toContain('zod');
  });

  it('o módulo de schemas do formulário só olha os schema.ts', () => {
    const source = readFileSync(resolve(root, 'components/form/schemas.ts'), 'utf-8');

    expect(source).toContain(
      "import.meta.glob<TemplateSchemaModule>('../../templates/*/schema.ts')",
    );
  });
});
