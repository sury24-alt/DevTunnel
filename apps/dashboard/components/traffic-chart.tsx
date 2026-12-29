"use client";

import { useCallback, useState } from "react";
import type { Metrics } from "@/lib/api";
import { compact } from "@/lib/utils";

const HEIGHT = 200;
const TOP = 10;
const BOTTOM = 24;
const LEFT = 44;

/** A round number at or above max that divides into 4 whole steps. */
function niceMax(max: number): number {
  if (max <= 4) return 4;
  const step = max / 4;
  const power = 10 ** Math.floor(Math.log10(step));
  const nice = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= step && Number.isInteger(s));
  return (nice ?? Math.ceil(step)) * 4;
}

export function TrafficChart({ metrics }: { metrics: Metrics }) {
  const { series, hours, step_seconds: step } = metrics;
  const [width, setWidth] = useState(0);
  const [active, setActive] = useState<number | null>(null);
  const measure = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    const o = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    o.observe(el);
    return () => o.disconnect();
  }, []);

  const label = (iso: string, long = false) => {
    const at = new Date(iso);
    const time: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit" };
    if (!long) return hours > 24 ? at.toLocaleDateString(undefined, { weekday: "short", day: "numeric" }) : at.toLocaleTimeString(undefined, time);
    const end = new Date(at.getTime() + step * 1000).toLocaleTimeString(undefined, time);
    return `${at.toLocaleString(undefined, { ...time, ...(hours > 24 && { weekday: "short" }) })} – ${end}`;
  };

  const max = niceMax(Math.max(...series.map((p) => p.requests)));
  const plot = HEIGHT - TOP - BOTTOM;
  const band = Math.max(width - LEFT, 0) / series.length;
  const bar = Math.max(Math.min(band - 2, 24), 1);
  const y = (n: number) => TOP + plot * (1 - n / max);
  const x = (i: number) => LEFT + band * i + (band - bar) / 2;
  const every = Math.ceil(series.length / Math.max(Math.floor((width - LEFT) / 90), 1));
  const point = active === null ? null : series[active];

  function key(e: React.KeyboardEvent) {
    const move = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!move) return;
    e.preventDefault();
    setActive((a) => Math.min(Math.max((a ?? series.length) + move, 0), series.length - 1));
  }

  return (
    <div>
      <ul className="mb-2 flex gap-4 text-muted-foreground">
        <Key color="var(--chart-requests)">Answered</Key>
        <Key color="var(--chart-errors)">Server errors (5xx)</Key>
      </ul>
      <div ref={measure} className="relative" style={{ height: HEIGHT }}>
        {width > 0 && (
          <svg
            width={width}
            height={HEIGHT}
            role="img"
            aria-label={`Requests over time: ${metrics.requests} in total, ${metrics.errors} server errors. Use the arrow keys to read each bar.`}
            tabIndex={0}
            onKeyDown={key}
            onBlur={() => setActive(null)}
            onPointerLeave={() => setActive(null)}
            onPointerMove={(e) => {
              const i = Math.floor((e.clientX - e.currentTarget.getBoundingClientRect().left - LEFT) / band);
              setActive(i >= 0 && i < series.length ? i : null);
            }}
          >
            {[0, 1, 2, 3, 4].map((i) => (
              <g key={i}>
                <line x1={LEFT} x2={width} y1={y((max / 4) * i)} y2={y((max / 4) * i)} stroke="var(--chart-grid)" />
                <text x={LEFT - 8} y={y((max / 4) * i)} dy="0.32em" textAnchor="end" className="fill-muted-foreground text-xs tabular-nums">
                  {max >= 10_000 ? compact.format((max / 4) * i) : ((max / 4) * i).toLocaleString("en")}
                </text>
              </g>
            ))}
            {series.map((p, i) => {
              const good = p.requests - p.errors;
              const gap = good && p.errors ? 2 : 0;
              return (
                <g key={p.at} opacity={active === null || active === i ? 1 : 0.55}>
                  {good > 0 && <Bar x={x(i)} w={bar} top={y(good)} bottom={y(0)} round={!p.errors} fill="var(--chart-requests)" />}
                  {p.errors > 0 && <Bar x={x(i)} w={bar} top={Math.min(y(p.requests), y(good) - gap - 2)} bottom={y(good) - gap} round fill="var(--chart-errors)" />}
                </g>
              );
            })}
            {series.map(
              (p, i) =>
                i % every === 0 && (
                  <text key={p.at} x={LEFT + band * i} y={HEIGHT - 6} className="fill-muted-foreground text-xs">
                    {label(p.at)}
                  </text>
                ),
            )}
          </svg>
        )}
        {point && active !== null && (
          <div
            aria-live="polite"
            className="pointer-events-none absolute top-0 z-10 rounded-md border bg-card px-3 py-2 whitespace-nowrap shadow-md"
            style={active < series.length / 2 ? { left: x(active) + bar + 8 } : { right: width - x(active) + 8 }}
          >
            <p className="text-muted-foreground">{label(point.at, true)}</p>
            <p>
              <strong className="font-semibold">{(point.requests - point.errors).toLocaleString("en")}</strong> answered
            </p>
            <p>
              <strong className="font-semibold">{point.errors.toLocaleString("en")}</strong> server errors
            </p>
          </div>
        )}
      </div>
      <details className="mt-3">
        <summary className="cursor-pointer text-muted-foreground">Show as a table</summary>
        <div className="mt-2 max-h-60 overflow-y-auto">
          <table className="w-full text-left tabular-nums [&_td]:py-1 [&_th]:py-1 [&_th]:font-medium">
            <thead>
              <tr>
                <th scope="col">Time</th>
                <th scope="col">Requests</th>
                <th scope="col">Server errors</th>
              </tr>
            </thead>
            <tbody>
              {series
                .filter((p) => p.requests)
                .map((p) => (
                  <tr key={p.at}>
                    <td>{label(p.at, true)}</td>
                    <td>{p.requests.toLocaleString("en")}</td>
                    <td>{p.errors.toLocaleString("en")}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

function Key({ color, children }: { color: string; children: React.ReactNode }) {
  return (
    <li className="flex items-center gap-2">
      <span aria-hidden className="size-2.5 rounded-[2px]" style={{ background: color }} />
      {children}
    </li>
  );
}

function Bar({ x, w, top, bottom, round, fill }: { x: number; w: number; top: number; bottom: number; round: boolean; fill: string }) {
  const r = round ? Math.min(4, w / 2, bottom - top) : 0;
  return <path fill={fill} d={`M${x},${bottom}V${top + r}q0,${-r} ${r},${-r}H${x + w - r}q${r},0 ${r},${r}V${bottom}Z`} />;
}
