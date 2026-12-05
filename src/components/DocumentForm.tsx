/**
 * Formulário de um documento, gerado a partir dos metadados dos campos.
 * A validação usa o mesmo schema do servidor (ver ./form/schemas.ts), então as
 * mensagens são as mesmas; o 422 do servidor também aparece campo a campo.
 * Nenhum dado do formulário é logado nem guardado no navegador. A única leitura de storage
 * é a do "Corrigir dados" (./form/handoff.ts), apagada na hora.
 * Campos com `group` viram seções (`<fieldset>` com "Etapa N de M" na legenda),
 * todas na mesma página: sem passos escondidos, o resumo de erros alcança qualquer campo.
 */
import { useEffect, useMemo, useRef, useState, type SubmitEvent } from 'react';
import type { z } from 'zod';
import { CAPTCHA_ACTIONS } from '../domain/captcha-actions';
import { isValidTokenFormat } from '../domain/token';
import type { FieldMeta } from '../domain/validation/fields';
import {
  interpretCreateOrderResponse,
  SUBMIT_MESSAGES,
  validateForm,
  type FieldErrorMap,
  type SubmitOutcome,
} from './form/errors';
import { toFormData } from './form/form-data';
import { createHandoffFill, fillIfEmpty, takeHandoff } from './form/handoff';
import { fieldId, inputModeFor, isSegmented, placeholderFor } from './form/layout';
import { maskFor } from './form/mask';
import { amountInWordsHint, formatMoneyOnBlur, sanitizeMoneyInput } from './form/money';
import { loadClientSchema } from './form/schemas';
import { formSections, looseRuns, sectionStepLabel } from './form/sections';
import { loadTurnstile, type TurnstileApi } from './form/turnstile';
import './DocumentForm.css';

interface Props {
  templateId: string;
  /** Preço já formatado ("R$ 9,90"). */
  priceLabel: string;
  fields: FieldMeta[];
  turnstileSiteKey: string;
}

export default function DocumentForm({ templateId, priceLabel, fields, turnstileSiteKey }: Props) {
  const names = useMemo(() => fields.map((f) => f.name), [fields]);
  const known = useMemo(() => new Set(names), [names]);
  const runs = useMemo(() => looseRuns(formSections(fields)), [fields]);

  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(names.map((n) => [n, ''])),
  );
  const [touched, setTouched] = useState<ReadonlySet<string>>(() => new Set());
  const [serverErrors, setServerErrors] = useState<FieldErrorMap>({});
  const [schema, setSchema] = useState<z.ZodType | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  // Resumo congelado no envio: não muda (nem é reanunciado) enquanto a pessoa corrige.
  const [summary, setSummary] = useState<SummaryItem[] | null>(null);
  const [summaryRequest, setSummaryRequest] = useState(0);
  const summaryRef = useRef<HTMLDivElement>(null);

  // "Corrigir dados" (tela do pedido): lido e apagado do sessionStorage uma vez só,
  // preenchido quando o schema carrega (regras em ./form/handoff.ts).
  const [handoff] = useState(() => createHandoffFill(() => readHandoff(templateId)));

  // Schema do documento (chunk próprio). Se falhar, o servidor ainda valida tudo.
  useEffect(() => {
    handoff.begin();
    let cancelled = false;
    loadClientSchema(templateId)
      .then((s) => {
        if (cancelled) return;
        setSchema(s);
        const filled = handoff.complete(fields, s);
        if (filled) setValues((prev) => fillIfEmpty(prev, filled));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [templateId, fields, handoff]);

  const {
    containerRef: captchaContainerRef,
    token: captchaToken,
    loadError: captchaLoadError,
    reset: resetCaptcha,
  } = useTurnstile(turnstileSiteKey);

  const clientErrors = useMemo(
    () => (schema ? validateForm(schema, known, toFormData(fields, values)) : {}),
    [schema, known, fields, values],
  );

  // Erro do servidor vale até a pessoa mexer no campo; o local, só depois do primeiro blur.
  const visibleErrors: Record<string, string> = {};
  for (const name of names) {
    const message = serverErrors[name] ?? (touched.has(name) ? clientErrors[name] : undefined);
    if (message) visibleErrors[name] = message;
  }

  function showSummary(errors: FieldErrorMap) {
    setSummary(
      fields
        .filter((f) => errors[f.name])
        .map((f) => ({ name: f.name, label: f.label, message: errors[f.name] ?? '' })),
    );
    setSummaryRequest((n) => n + 1);
  }

  useEffect(() => {
    if (summaryRequest > 0) summaryRef.current?.focus();
  }, [summaryRequest]);

  function setValue(field: FieldMeta, raw: string) {
    const mask = maskFor(field);
    const value = mask ? mask(raw) : field.kind === 'money' ? sanitizeMoneyInput(raw) : raw;
    setValues((prev) => ({ ...prev, [field.name]: value }));
    if (serverErrors[field.name]) {
      setServerErrors((prev) => withoutKey(prev, field.name));
    }
  }

  function onBlur(field: FieldMeta) {
    if (field.kind === 'money') {
      setValues((prev) => ({ ...prev, [field.name]: formatMoneyOnBlur(prev[field.name] ?? '') }));
    }
    setTouched((prev) => (prev.has(field.name) ? prev : new Set(prev).add(field.name)));
  }

  function renderField(field: FieldMeta) {
    return (
      <FormField
        key={field.name}
        field={field}
        value={values[field.name] ?? ''}
        error={visibleErrors[field.name]}
        onChange={(raw) => setValue(field, raw)}
        onBlur={() => onBlur(field)}
      />
    );
  }

  async function onSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setSubmitError(null);
    setTouched(new Set(names));

    const formData = toFormData(fields, values);
    const errors = schema ? validateForm(schema, known, formData) : {};
    if (Object.keys(errors).length > 0) {
      showSummary(errors);
      return;
    }
    setSummary(null);
    if (!captchaToken) {
      setSubmitError(SUBMIT_MESSAGES.captchaMissing);
      return;
    }

    setSubmitting(true);
    let outcome: SubmitOutcome;
    try {
      const response = await fetch('/api/orders', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ templateId, formData, captchaToken: captchaToken }),
      });
      const body: unknown = await response.json().catch(() => null);
      outcome = interpretCreateOrderResponse(response.status, body, known, isValidTokenFormat);
    } catch {
      outcome = { kind: 'error', message: SUBMIT_MESSAGES.network, resetCaptcha: true };
    }

    if (outcome.kind === 'created') {
      // Token no fragmento: o navegador não manda o `#...` ao servidor nem no Referer.
      window.location.assign(`/pedido/#${outcome.token}`);
      return; // continua "Enviando..." até a próxima página abrir
    }
    setSubmitting(false);
    if (outcome.kind === 'invalid') {
      setServerErrors(outcome.fields);
      showSummary(outcome.fields);
      return;
    }
    setSubmitError(outcome.message);
    if (outcome.resetCaptcha) resetCaptcha();
  }

  return (
    <form className="doc-form" noValidate onSubmit={onSubmit}>
      {summary && summary.length > 0 && (
        // Sem role="alert": o foco no bloco (tabIndex -1) já faz o leitor de tela ler o resumo.
        <div
          className="doc-form__summary"
          tabIndex={-1}
          ref={summaryRef}
          aria-labelledby="resumo-erros-titulo"
        >
          <p className="doc-form__summary-title" id="resumo-erros-titulo">
            {summary.length === 1
              ? 'Confira 1 campo antes de continuar:'
              : `Confira ${summary.length} campos antes de continuar:`}
          </p>
          <ul>
            {summary.map((item) => (
              <li key={item.name}>
                <a
                  href={`#${fieldId(item.name)}`}
                  onClick={(e) => {
                    e.preventDefault();
                    document.getElementById(fieldId(item.name))?.focus();
                  }}
                >
                  {item.label}: {item.message}
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Campos soltos seguidos dividem um cartão; sem seções, é a lista corrida de sempre. */}
      <div className="doc-form__fields">
        {runs.map((block) =>
          Array.isArray(block) ? (
            <div key={`soltos-${block[0]?.name ?? ''}`} className="doc-form__loose card">
              {block.map(renderField)}
            </div>
          ) : (
            <fieldset key={`secao-${block.step}`} className="doc-section card">
              <legend className="doc-section__legend">
                <span className="doc-section__step">
                  {sectionStepLabel(block.step, block.totalSteps)}
                  {/* Pausa para o leitor de tela entre a etapa e o nome; na tela, a quebra de linha basta. */}
                  <span className="visually-hidden">: </span>
                </span>
                <span className="doc-section__title">{block.label}</span>
              </legend>
              <div className="doc-section__fields">{block.fields.map(renderField)}</div>
            </fieldset>
          ),
        )}
      </div>

      <div className="doc-form__captcha">
        <div ref={captchaContainerRef} />
        {captchaLoadError && (
          <p className="doc-form__error" role="alert">
            Não foi possível carregar a verificação anti-robô. Confira sua conexão e recarregue a
            página.
          </p>
        )}
      </div>

      <p className="small muted doc-form__privacy">
        Usamos estes dados só para montar o seu documento. Sem pagamento, eles são apagados em 48
        horas; com pagamento, em 30 dias. Não pedimos cadastro. O documento é um modelo e não
        substitui orientação jurídica. <a href="/privacidade/">Política de privacidade</a> ·{' '}
        <a href="/termos/">Termos de uso</a>
      </p>

      <p className="doc-form__error doc-form__submit-error" role="alert" aria-live="assertive">
        {submitError}
      </p>

      <button type="submit" className="button button--block" disabled={submitting}>
        {submitting ? (
          'Enviando...'
        ) : (
          <>
            Ver prévia <span aria-hidden="true">→</span>
          </>
        )}
      </button>
      <p className="small muted doc-form__price">
        A prévia é grátis. Só paga ({priceLabel}) se quiser baixar o PDF.
      </p>
    </form>
  );
}

interface SummaryItem {
  name: string;
  label: string;
  message: string;
}

interface FieldProps {
  field: FieldMeta;
  value: string;
  error: string | undefined;
  onChange: (value: string) => void;
  onBlur: () => void;
}

/** Tempo sem digitar antes de o leitor de tela ouvir o valor por extenso. */
const HINT_ANNOUNCE_DELAY_MS = 1000;

function FormField({ field, value, error, onChange, onBlur }: FieldProps) {
  const id = fieldId(field.name);
  const helpId = field.help ? `${id}-ajuda` : undefined;
  const errorId = `${id}-erro`;
  const hint = field.kind === 'money' ? amountInWordsHint(field, value) : null;
  // A dica visível muda a cada tecla; a região viva só recebe o valor quando a digitação para.
  const announcedHint = useSettledValue(hint, HINT_ANNOUNCE_DELAY_MS);
  const hintId = field.kind === 'money' ? `${id}-extenso` : undefined;
  const describedBy =
    [helpId, hintId, error ? errorId : undefined].filter(Boolean).join(' ') || undefined;
  const common = {
    id,
    name: field.name,
    value,
    required: field.required,
    'aria-invalid': error ? true : undefined,
    'aria-describedby': describedBy,
    onBlur,
  } as const;

  const label = (
    <>
      {field.label}
      {!field.required && <span className="doc-field__optional"> (opcional)</span>}
    </>
  );

  const help = field.help && (
    <p id={helpId} className="doc-field__help">
      {field.help}
    </p>
  );
  // Sempre no DOM (vazia sem erro): uma região `aria-live` só anuncia o que muda nela.
  const errorLine = (
    <p id={errorId} className="doc-form__error" aria-live="polite">
      {error}
    </p>
  );

  if (field.kind === 'select' && isSegmented(field)) {
    return (
      <fieldset
        className="doc-field doc-field--segmented"
        aria-describedby={describedBy}
        aria-invalid={error ? true : undefined}
      >
        <legend className="doc-field__label">{label}</legend>
        {help}
        <div className="segmented">
          {field.options.map((option, index) => (
            <label key={option.value} className="segmented__option">
              <input
                type="radio"
                id={index === 0 ? id : undefined}
                name={field.name}
                value={option.value}
                checked={value === option.value}
                onChange={() => onChange(option.value)}
                onBlur={onBlur}
              />
              <span>{option.label}</span>
            </label>
          ))}
        </div>
        {errorLine}
      </fieldset>
    );
  }

  let control;
  switch (field.kind) {
    case 'textarea':
      control = <textarea {...common} rows={4} onChange={(e) => onChange(e.target.value)} />;
      break;
    case 'select':
      control = (
        <select {...common} onChange={(e) => onChange(e.target.value)}>
          <option value="">Selecione</option>
          {field.options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      );
      break;
    case 'date':
      control = (
        <input
          {...common}
          type="date"
          min={field.min}
          max={field.max}
          onChange={(e) => onChange(e.target.value)}
        />
      );
      break;
    case 'money':
      control = (
        <div className="doc-field__money">
          <span aria-hidden="true">R$</span>
          <input
            {...common}
            type="text"
            inputMode="decimal"
            autoComplete="off"
            placeholder={placeholderFor(field)}
            onChange={(e) => onChange(e.target.value)}
          />
        </div>
      );
      break;
    default:
      control = (
        <input
          {...common}
          type="text"
          inputMode={inputModeFor(field)}
          autoComplete="off"
          autoCapitalize={
            field.kind === 'cnpj' || field.kind === 'cpfOrCnpj' ? 'characters' : undefined
          }
          spellCheck={field.kind === 'text' ? undefined : false}
          placeholder={placeholderFor(field)}
          onChange={(e) => onChange(e.target.value)}
        />
      );
  }

  return (
    <div className="doc-field">
      <label className="doc-field__label" htmlFor={id}>
        {label}
      </label>
      {help}
      {control}
      {hintId && (
        <>
          {/* Visual: acompanha a digitação. Escondida do leitor de tela, que ouve a de baixo. */}
          <p className="doc-field__hint" aria-hidden="true">
            {hint}
          </p>
          {/* Sempre no DOM (região viva só anuncia o que muda nela); atualiza só depois da pausa. */}
          <p id={hintId} className="visually-hidden" aria-live="polite">
            {announcedHint}
          </p>
        </>
      )}
      {errorLine}
    </div>
  );
}

/** `value` depois de `delayMs` sem mudar (para não anunciar a cada tecla). */
function useSettledValue<T>(value: T, delayMs: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return settled;
}

/** Widget do Turnstile: carrega o script, renderiza e guarda o token (uso único). */
function useTurnstile(siteKey: string) {
  const containerRef = useRef<HTMLDivElement>(null);
  const widget = useRef<{ api: TurnstileApi; id: string } | null>(null);
  const [token, setToken] = useState('');
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    loadTurnstile()
      .then((api) => {
        const container = containerRef.current;
        if (cancelled || !container) return;
        const id = api.render(container, {
          sitekey: siteKey,
          action: CAPTCHA_ACTIONS.createOrder,
          language: 'pt-br',
          size: 'flexible',
          theme: 'light',
          callback: (t) => setToken(t),
          'expired-callback': () => setToken(''),
          'error-callback': () => setToken(''),
        });
        if (id) widget.current = { api, id };
      })
      .catch(() => {
        if (!cancelled) setLoadError(true);
      });
    return () => {
      cancelled = true;
      if (widget.current) widget.current.api.remove(widget.current.id);
      widget.current = null;
    };
  }, [siteKey]);

  return {
    containerRef,
    token,
    loadError,
    reset() {
      setToken('');
      if (widget.current) widget.current.api.reset(widget.current.id);
    },
  };
}

/** Dados do "Corrigir dados" deste documento, ou `null`. Nunca lança (storage bloqueado). */
function readHandoff(templateId: string): unknown {
  try {
    return takeHandoff(window.sessionStorage, templateId, Date.now());
  } catch {
    return null;
  }
}

function withoutKey(map: FieldErrorMap, key: string): FieldErrorMap {
  const copy = { ...map };
  delete copy[key];
  return copy;
}
