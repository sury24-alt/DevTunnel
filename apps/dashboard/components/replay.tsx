"use client";

import "@rrweb/replay/dist/style.css";
import { type Replayer as Player, Replayer } from "@rrweb/replay";
import { Pause, Play } from "lucide-react";
import { useEffect, useImperativeHandle, useRef, useState } from "react";
import useSWR from "swr";
import { Loaded } from "@/components/page";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/form";
import { get, type RecordingDetail } from "@/lib/api";
import { clock } from "@/lib/steps";

type Events = Exclude<ConstructorParameters<typeof Replayer>[0][number], string>[];
export type ReplayHandle = { seek: (timestamp: number) => void };
export type Mark = { t: number; bad: boolean };

/** Plays a recording. Pages are rebuilt without their scripts, in a sandboxed frame. */
export function Replay({ recording, marks, ref }: { recording: RecordingDetail; marks: Mark[]; ref: React.Ref<ReplayHandle> }) {
  // The chunks never change once they exist, so their list identifies the content.
  const { data, error, mutate } = useSWR(
    ["replay", recording.id, recording.chunks.join()],
    async () => {
      const all: Events = [];
      for (const n of recording.chunks) all.push(...(await get<Events>(`/recordings/${recording.id}/chunks/${n}`)));
      return all.sort((a, b) => a.timestamp - b.timestamp);
    },
    { revalidateOnFocus: false, revalidateIfStale: false },
  );
  return (
    <Loaded data={data} error={error} retry={() => mutate()}>
      {(events) =>
        events.length < 2 ? <p className="p-6 text-muted-foreground">There is nothing to play yet.</p> : <Stage events={events} marks={marks} ref={ref} />
      }
    </Loaded>
  );
}

function Stage({ events, marks, ref }: { events: Events; marks: Mark[]; ref: React.Ref<ReplayHandle> }) {
  const stage = useRef<HTMLDivElement>(null);
  const player = useRef<Player | null>(null);
  const [playing, setPlaying] = useState(false);
  const [at, setAt] = useState(0);
  const [speed, setSpeed] = useState(1);
  const start = events[0].timestamp;
  const length = events[events.length - 1].timestamp - start;

  useEffect(() => {
    const root = stage.current;
    if (!root) return;
    const p = new Replayer(events, {
      root,
      skipInactive: true,
      mouseTail: false,
      showWarning: false,
      triggerFocus: false, // or the recorded page would take the keyboard from ours
      insertStyleRules: ["devtunnel-recorder { display: none !important }"],
    });
    player.current = p;
    let size = { width: 1280, height: 720 };
    const fit = () => {
      const scale = Math.min(root.clientWidth / size.width, (innerHeight * 0.65) / size.height, 1);
      p.wrapper.style.transform = `scale(${scale})`;
      p.wrapper.style.transformOrigin = "0 0";
      p.wrapper.style.marginLeft = `${Math.max(0, (root.clientWidth - size.width * scale) / 2)}px`;
      root.style.height = `${size.height * scale}px`;
    };
    p.on("resize", (s) => {
      size = s as typeof size;
      fit();
    });
    p.on("finish", () => setPlaying(false));
    p.pause(0);
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(root);
    const timer = setInterval(() => setAt(Math.min(p.getCurrentTime(), length)), 100);
    return () => {
      clearInterval(timer);
      observer.disconnect();
      p.destroy();
      root.replaceChildren();
      player.current = null;
    };
  }, [events, length]);

  function go(to: number, play: boolean) {
    const p = player.current;
    if (!p) return;
    const t = Math.min(Math.max(to, 0), length);
    if (play) p.play(t);
    else p.pause(t);
    setPlaying(play);
    setAt(t);
  }
  // A moment early, so that the change itself is seen.
  useImperativeHandle(ref, () => ({ seek: (timestamp) => go(timestamp - start - 300, false) }));

  return (
    <div>
      <div ref={stage} className="relative overflow-hidden bg-muted" />
      <div className="flex items-center gap-3 border-t p-3">
        <Button size="icon" aria-label={playing ? "Pause" : "Play"} onClick={() => go(at >= length ? 0 : at, !playing)}>
          {playing ? <Pause /> : <Play />}
        </Button>
        <span className="whitespace-nowrap tabular-nums">
          {clock(at)} / {clock(length)}
        </span>
        <div className="relative flex-1">
          <input
            type="range"
            aria-label="Position in the recording"
            aria-valuetext={clock(at)}
            className="block w-full accent-primary"
            min={0}
            max={length}
            value={at}
            onChange={(e) => go(Number(e.target.value), false)}
          />
          <div aria-hidden className="pointer-events-none absolute inset-x-2 -bottom-1.5 h-1">
            {marks.map((m, i) => (
              <span
                key={i}
                className={`absolute size-1 rounded-full ${m.bad ? "bg-destructive" : "bg-muted-foreground"}`}
                style={{ left: `${Math.min(100, Math.max(0, ((m.t - start) / length) * 100))}%` }}
              />
            ))}
          </div>
        </div>
        <Select
          aria-label="Speed"
          className="w-20"
          value={speed}
          onChange={(e) => {
            const s = Number(e.target.value);
            setSpeed(s);
            player.current?.setConfig({ speed: s });
          }}
        >
          {[0.5, 1, 2, 4].map((s) => (
            <option key={s} value={s}>
              {s}×
            </option>
          ))}
        </Select>
      </div>
    </div>
  );
}
