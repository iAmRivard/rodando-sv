import type { CarBody, CarColor } from '../../shared/contracts';

interface CarPreviewProps {
  body: CarBody;
  color: CarColor;
  label?: string;
  compact?: boolean;
}

export function CarPreview({ body, color, label, compact = false }: CarPreviewProps) {
  return (
    <div
      className={`car-visual car-visual--${body} color-${color}${compact ? ' car-visual--compact' : ''}`}
      role="img"
      aria-label={label ?? `Carrocería ${body}`}
    >
      <span className="car-visual__cabin" />
      <span className="car-visual__stripe" />
      <span className="car-visual__light car-visual__light--left" />
      <span className="car-visual__light car-visual__light--right" />
    </div>
  );
}
