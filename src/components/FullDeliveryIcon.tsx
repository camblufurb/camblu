interface FullDeliveryIconProps {
  height?: number;
}

export function FullDeliveryIcon({ height = 14 }: FullDeliveryIconProps) {
  return (
    <svg
      viewBox="0 0 41 13"
      height={height}
      style={{ inlineSize: 'auto', display: 'inline-block', verticalAlign: 'middle', flexShrink: 0 }}
      aria-hidden="true"
    >
      <use href="#full_icon" />
    </svg>
  );
}
