/**
 * Seções do formulário a partir do `group` de cada campo (só apresentação; testável sem DOM).
 * - Campos seguidos com o mesmo grupo formam uma seção, na ordem em que vieram.
 * - Campo sem grupo fica solto, no mesmo lugar.
 * - O mesmo grupo em dois trechos separados é erro de declaração: lança, para o
 *   build (as páginas são pré-renderizadas) falhar em vez de mostrar duas seções iguais.
 * - Rótulo vazio ou com espaço nas pontas também lança (legenda vazia ou "igual mas diferente").
 */
import type { FieldMeta } from '../../domain/validation/fields';

export interface FormSection {
  kind: 'section';
  label: string;
  /** Posição entre as seções (1, 2, ...); campos soltos não contam. */
  step: number;
  totalSteps: number;
  fields: FieldMeta[];
}

export type FormBlock = FormSection | { kind: 'field'; field: FieldMeta };

export function formSections(fields: readonly FieldMeta[]): FormBlock[] {
  const blocks: FormBlock[] = [];
  const sections: FormSection[] = [];

  for (const field of fields) {
    const label = field.group;
    const last = blocks.at(-1);
    if (label === undefined) {
      blocks.push({ kind: 'field', field });
    } else if (last?.kind === 'section' && last.label === label) {
      last.fields.push(field);
    } else if (label.trim() === '' || label !== label.trim()) {
      // Defesa em profundidade: o `inGroup` já recusa, mas o metadado pode vir de outro lugar.
      throw new Error(`Form group has an invalid label: "${label}"`);
    } else if (sections.some((s) => s.label === label)) {
      throw new Error(`Form group "${label}" is split: its fields must be consecutive`);
    } else {
      const section: FormSection = {
        kind: 'section',
        label,
        step: sections.length + 1,
        totalSteps: 0,
        fields: [field],
      };
      sections.push(section);
      blocks.push(section);
    }
  }
  for (const section of sections) section.totalSteps = sections.length;
  return blocks;
}

/** Junta campos soltos seguidos num bloco só (um cartão por trecho solto). */
export function looseRuns(blocks: readonly FormBlock[]): (FormSection | FieldMeta[])[] {
  const out: (FormSection | FieldMeta[])[] = [];
  for (const block of blocks) {
    if (block.kind === 'section') {
      out.push(block);
      continue;
    }
    const last = out.at(-1);
    if (Array.isArray(last)) last.push(block.field);
    else out.push([block.field]);
  }
  return out;
}

/** Texto da `<legend>`: o leitor de tela lê a etapa e o nome juntos ao entrar na seção. */
export function sectionStepLabel(step: number, totalSteps: number): string {
  return `Etapa ${step} de ${totalSteps}`;
}
