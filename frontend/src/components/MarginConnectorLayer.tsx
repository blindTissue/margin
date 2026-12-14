export interface ConnectorCurve {
  id: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  tone: 'open' | 'draft' | 'resolved' | 'merged';
  active: boolean;
}

interface MarginConnectorLayerProps {
  connectors: ConnectorCurve[];
}

/**
 * Non-mutating SVG overlay bridging the gutter between highlighted text spans in MainDocument
 * and their anchored cards in MarginRail.
 */
export function MarginConnectorLayer({ connectors }: MarginConnectorLayerProps) {
  if (connectors.length === 0) return null;

  // Render inactive curves first, active (focused/hovered) curve on top
  const sorted = [...connectors].sort((a, b) => Number(a.active) - Number(b.active));

  return (
    <svg className="margin-connector-layer" aria-hidden="true">
      {sorted.map((c) => {
        const dx = Math.max(12, Math.abs(c.x2 - c.x1));
        const cp = Math.min(dx * 0.55, 28);
        const path = `M ${c.x1} ${c.y1} C ${c.x1 + cp} ${c.y1}, ${c.x2 - cp} ${c.y2}, ${c.x2} ${c.y2}`;
        const cls = `margin-connector margin-connector--${c.tone} ${c.active ? 'margin-connector--active' : ''}`;
        return (
          <g key={c.id} className={cls}>
            <path d={path} fill="none" />
            <circle cx={c.x1} cy={c.y1} r={c.active ? 3.5 : 2.2} />
            <circle cx={c.x2} cy={c.y2} r={c.active ? 3.5 : 2.2} />
          </g>
        );
      })}
    </svg>
  );
}
