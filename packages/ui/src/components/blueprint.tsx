import { formatEuro, type Cents } from '@budget/domain';
import { Check, ChevronLeft, ChevronRight, Circle, CircleAlert, Clock } from 'lucide-react';
import {
  useId,
  type ComponentPropsWithoutRef,
  type ElementType,
  type ReactNode,
  type SVGProps,
} from 'react';
import { HIDDEN_AMOUNT, useAmountPrivacy } from '../amount-privacy';
import { DimensionLine } from '../charts/frame';
import { ElevationMark } from '../charts/elevation-mark';
import { cx } from './cx';

/*
 * Blueprint primitives (docs/design/BLUEPRINT.md §5). Presentation only: no data access, no
 * thresholds. Callers decide the tone or state; these parts only draw it.
 */

export type AmountTone = 'auto' | 'neutral' | 'critical' | 'ok' | 'delta';
export type AmountSize = 'table' | 'body' | 'figure' | 'display' | 'hero';

export interface AmountProps {
  cents: Cents;
  /**
   * `auto`: ink, whatever the sign. `neutral`: secondary ink. `critical`: the user must act.
   * `ok`: covered. `delta`: a deviation, with explicit sign and plus/minus ink.
   */
  tone?: AmountTone;
  size?: AmountSize;
  /** Hide cents (KPIs). Lists keep them. */
  whole?: boolean;
  className?: string;
}

/** An amount: de-AT format, true minus, tabular figures, colour by rule and never by sign. */
export function Amount({ cents, tone = 'auto', size, whole = false, className }: AmountProps) {
  const hidden = useAmountPrivacy();
  const direction = tone === 'delta' ? (cents > 0 ? 'plus' : cents < 0 ? 'minus' : 'zero') : null;
  return (
    <span
      className={cx(
        'bp-amount',
        `bp-amount-${tone}`,
        direction && `bp-amount-${direction}`,
        size && `bp-amount-${size}`,
        className,
      )}
    >
      {hidden ? `${HIDDEN_AMOUNT} €` : formatEuro(cents, { cents: !whole, sign: tone === 'delta' })}
    </span>
  );
}

export type StatusChipState = 'ok' | 'open' | 'due' | 'critical';

const CHIP = {
  ok: { Icon: Check, label: 'geprüft' },
  open: { Icon: Circle, label: 'offen' },
  due: { Icon: Clock, label: 'fällig' },
  critical: { Icon: CircleAlert, label: 'kritisch' },
} as const;

export interface StatusChipProps {
  state: StatusChipState;
  /** Replaces the default text of the state. A critical chip should say what is wrong. */
  children?: ReactNode;
  /** Relative time after the text, e.g. "vor 21 Tagen". */
  since?: string;
}

/** Status with icon and text. Exactly four states; anything else is not a status. */
export function StatusChip({ state, children, since }: StatusChipProps) {
  const { Icon, label } = CHIP[state];
  return (
    <span className={cx('bp-chip', `bp-chip-${state}`)}>
      <Icon size={16} strokeWidth={1.75} aria-hidden="true" />
      <span>{children ?? label}</span>
      {since && <span className="bp-chip-since">{since}</span>}
    </span>
  );
}

type ActionLinkProps<T extends ElementType> = {
  /** Link component of the app (router link). Defaults to a plain anchor. */
  as?: T;
  children: ReactNode;
} & Omit<ComponentPropsWithoutRef<T>, 'as' | 'children'>;

/** Navigation to a fuller view, always with a trailing arrow. Never triggers an action. */
export function ActionLink<T extends ElementType = 'a'>({
  as,
  children,
  className,
  ...rest
}: ActionLinkProps<T> & { className?: string }) {
  const Link: ElementType = as ?? 'a';
  return (
    <Link className={cx('bp-action-link', className)} {...rest}>
      {children}
      <span aria-hidden="true">{' →'}</span>
    </Link>
  );
}

export interface SectionCardProps extends Omit<
  ComponentPropsWithoutRef<'section'>,
  'title' | 'aria-labelledby'
> {
  /** Position number in reading order; restarts on every page. */
  no: number;
  title: ReactNode;
  /** `ActionLink` to the full view. */
  link?: ReactNode;
  /** Small mark directly after the title (e.g. a source hint). Not a second link. */
  titleAside?: ReactNode;
  /** Id of the heading, when the page links or tests address it. */
  headingId?: string | undefined;
  /** `compact` for dense overview pages: tighter padding, same parts. */
  density?: 'regular' | 'compact';
  level?: 'h2' | 'h3';
}

/**
 * Position number of a visible report section, counted by CSS in reading order. Reports show
 * different sections per view, so a written number would go wrong. Not for collapsed details.
 */
export function SectionNumber() {
  return <span className="bp-section-no bp-section-auto" aria-hidden="true" />;
}

/** One numbered section of a page: position number, title, optional link, body. */
export function SectionCard({
  no,
  title,
  link,
  titleAside,
  headingId,
  density = 'regular',
  level: Heading = 'h2',
  children,
  className,
  ...rest
}: SectionCardProps) {
  const ownId = useId();
  const id = headingId ?? ownId;
  return (
    <section
      {...rest}
      className={cx('bp-section', density === 'compact' && 'bp-section-compact', className)}
      aria-labelledby={id}
    >
      <div className="bp-section-head">
        <div className="bp-section-heading">
          <span className="bp-section-no" aria-hidden="true">
            {no}
          </span>
          <Heading id={id} className="bp-section-title">
            {title}
          </Heading>
          {titleAside}
        </div>
        {link && <span className="bp-section-link">{link}</span>}
      </div>
      {children}
    </section>
  );
}

export interface StatHeroProps {
  /** Title above the figure; left out while there is nothing to name. */
  label?: ReactNode;
  /** Makes the label the heading of its section. */
  headingId?: string;
  /** The hero figure, normally `<Amount size="hero" />`. */
  children: ReactNode;
  /** One quiet line under the figure. */
  sub?: ReactNode;
  /** Only when the user must act; say what to do. */
  warning?: ReactNode;
}

/** The one large figure of a page: label, figure, sub-line, optional warning. Left-aligned. */
export function StatHero({ label, headingId, children, sub, warning }: StatHeroProps) {
  const Label = headingId ? 'h2' : 'div';
  return (
    <div className="bp-hero">
      {label && (
        <Label id={headingId} className="bp-hero-label">
          {label}
        </Label>
      )}
      <div className="bp-hero-figure">{children}</div>
      {sub && <div className="bp-hero-sub">{sub}</div>}
      {warning && (
        <div className="bp-hero-warning">
          <CircleAlert size={16} strokeWidth={1.75} aria-hidden="true" />
          <span>{warning}</span>
        </div>
      )}
    </div>
  );
}

export interface PeriodStepperProps {
  /** The period shown, e.g. "Dezember 2026". */
  label: string;
  onPrevious?: (() => void) | undefined;
  onNext?: (() => void) | undefined;
  previousLabel?: string;
  nextLabel?: string;
}

/** Steps a period backwards and forwards: `‹ Dezember 2026 ›`. */
export function PeriodStepper({
  label,
  onPrevious,
  onNext,
  previousLabel = 'Vorheriger Zeitraum',
  nextLabel = 'Nächster Zeitraum',
}: PeriodStepperProps) {
  return (
    <div className="bp-period" role="group" aria-label="Zeitraum wechseln">
      <button
        type="button"
        className="bp-period-step"
        aria-label={previousLabel}
        onClick={onPrevious}
        disabled={!onPrevious}
      >
        <ChevronLeft size={20} strokeWidth={1.5} aria-hidden="true" />
      </button>
      <span className="bp-period-label" aria-live="polite">
        {label}
      </span>
      <button
        type="button"
        className="bp-period-step"
        aria-label={nextLabel}
        onClick={onNext}
        disabled={!onNext}
      >
        <ChevronRight size={20} strokeWidth={1.5} aria-hidden="true" />
      </button>
    </div>
  );
}

export interface PageHeaderProps {
  title: ReactNode;
  /** View dropdown; sits left of the period. */
  view?: ReactNode;
  /** `PeriodStepper` or one segmented range control. */
  period?: ReactNode;
  /** Page actions; at most one primary button. */
  actions?: ReactNode;
}

/** Title block of a page: title left, view and period in a fixed slot, actions right. */
export function PageHeader({ title, view, period, actions }: PageHeaderProps) {
  return (
    <header className="bp-page-header">
      <h1 className="bp-page-title">{title}</h1>
      {(view || period) && (
        <div className="bp-page-controls">
          {view}
          {period}
        </div>
      )}
      {actions && <div className="bp-page-actions">{actions}</div>}
    </header>
  );
}

type AnnotationBase = {
  /** Uppercase technical label, e.g. "Deckel". */
  label: string;
  /** Formatted figure after the label. */
  value?: string | undefined;
  /** Rotstift: only when the annotated value means "act now". */
  alert?: boolean | undefined;
};

export type ChartAnnotationProps = AnnotationBase &
  (
    | { kind: 'reference'; y: number; x1: number; x2: number; align?: 'start' | 'end' }
    | {
        kind: 'dimension';
        orientation: 'horizontal' | 'vertical';
        from: number;
        to: number;
        at: number;
        extend?: number;
      }
    | { kind: 'callout'; x: number; y: number; shelf?: number; align?: 'start' | 'end' }
  );

function AnnotationText({
  label,
  value,
  alert,
  ...rest
}: AnnotationBase & SVGProps<SVGTextElement>) {
  return (
    <text className={alert ? 'bp-annotation-text is-alert' : 'bp-annotation-text'} {...rest}>
      {label.toUpperCase()}
      {value && <tspan className="bp-annotation-value"> {value}</tspan>}
    </text>
  );
}

/**
 * Annotation inside a chart `<svg>`: a reference line with end ticks, a dimension between two
 * positions, or a callout at a measured point. The label sits at the object, not in a legend.
 */
export function ChartAnnotation(props: ChartAnnotationProps) {
  const { label, value, alert = false } = props;
  if (props.kind === 'callout') {
    return (
      <ElevationMark
        x={props.x}
        y={props.y}
        {...(props.shelf !== undefined && { shelf: props.shelf })}
        {...(props.align !== undefined && { align: props.align })}
        label={value ? `${label.toUpperCase()} ${value}` : label.toUpperCase()}
      />
    );
  }
  if (props.kind === 'dimension') {
    const vertical = props.orientation === 'vertical';
    const mid = (props.from + props.to) / 2;
    return (
      <g>
        <DimensionLine
          orientation={props.orientation}
          from={props.from}
          to={props.to}
          at={props.at}
          {...(props.extend !== undefined && { extend: props.extend })}
          alert={alert}
        />
        <AnnotationText
          label={label}
          value={value}
          alert={alert}
          x={vertical ? props.at + 8 : mid}
          y={vertical ? mid : props.at - 8}
          textAnchor={vertical ? 'start' : 'middle'}
          {...(vertical && { dominantBaseline: 'middle' as const })}
        />
      </g>
    );
  }
  const { y, x1, x2, align = 'end' } = props;
  return (
    <g>
      <line
        x1={x1}
        x2={x2}
        y1={y}
        y2={y}
        className={alert ? 'bp-reference is-alert' : 'bp-reference'}
      />
      {[x1, x2].map((x) => (
        <line
          key={x}
          x1={x}
          x2={x}
          y1={y - 4}
          y2={y + 4}
          className={alert ? 'bp-reference is-alert' : 'bp-reference'}
        />
      ))}
      <AnnotationText
        label={label}
        value={value}
        alert={alert}
        x={align === 'end' ? x2 : x1}
        y={y - 6}
        textAnchor={align}
      />
    </g>
  );
}
