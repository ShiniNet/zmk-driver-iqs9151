import { useRef, useState } from "react";
import type { Lang } from "../settingsSchema";

interface ClickEventLog {
  id: number;
  label: string;
  time: string;
}

export function TestPad({ lang }: { lang: Lang }) {
  const [scrollPos, setScrollPos] = useState({ x: 0, y: 0 });
  const [lastWheel, setLastWheel] = useState({ dx: 0, dy: 0 });
  const [activeButtons, setActiveButtons] = useState<number>(0);
  const [events, setEvents] = useState<ClickEventLog[]>([]);
  const nextId = useRef(1);
  const scrollBoxRef = useRef<HTMLDivElement>(null);

  const pushEvent = (label: string) => {
    const now = new Date();
    const time = now.toTimeString().slice(0, 8);
    setEvents((prev) => [{ id: nextId.current++, label, time }, ...prev].slice(0, 12));
  };

  const buttonName = (button: number) => {
    switch (button) {
      case 0:
        return lang === "ja" ? "左クリック (MB1)" : "Left Click (MB1)";
      case 1:
        return lang === "ja" ? "中クリック (MB3)" : "Middle Click (MB3)";
      case 2:
        return lang === "ja" ? "右クリック (MB2)" : "Right Click (MB2)";
      case 3:
        return lang === "ja" ? "戻る (MB4)" : "Back (MB4)";
      case 4:
        return lang === "ja" ? "進む (MB5)" : "Forward (MB5)";
      default:
        return `Button ${button}`;
    }
  };

  const resetScrollCenter = () => {
    if (scrollBoxRef.current) {
      scrollBoxRef.current.scrollTo({ left: 400, top: 400, behavior: "smooth" });
    }
  };

  return (
    <div className="testpad-grid">
      <div className="card">
        <div className="card-header-row">
          <div>
            <h3>{lang === "ja" ? "スクロール ＆ 慣性テスト領域" : "Scroll & Inertia Test Area"}</h3>
            <p className="muted">
              {lang === "ja"
                ? "枠内で 2本指スクロールや慣性フリック・ナチュラルスクロールの効きを確認できます。"
                : "Test 2-finger scrolling, inertial coasting, and natural scroll inversion inside this box."}
            </p>
          </div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={resetScrollCenter}>
            {lang === "ja" ? "中央へ戻す" : "Center"}
          </button>
        </div>

        <div className="telemetry-bar">
          <span>
            Scroll: ({Math.round(scrollPos.x)}, {Math.round(scrollPos.y)})
          </span>
          <span>
            Last Wheel Δ: ({Math.round(lastWheel.dx)}, {Math.round(lastWheel.dy)})
          </span>
        </div>

        <div
          ref={scrollBoxRef}
          className="scroll-arena"
          onScroll={(e) => {
            const el = e.currentTarget;
            setScrollPos({ x: el.scrollLeft, y: el.scrollTop });
          }}
          onWheel={(e) => {
            setLastWheel({ dx: e.deltaX, dy: e.deltaY });
          }}
        >
          <div className="scroll-canvas">
            {Array.from({ length: 16 }).map((_, r) => (
              <div key={r} className="scroll-row">
                {Array.from({ length: 16 }).map((__, c) => (
                  <div key={c} className="scroll-cell">
                    {r + 1},{c + 1}
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-header-row">
          <div>
            <h3>{lang === "ja" ? "タップ / TapDrag / ボタンテスト" : "Tap / TapDrag / Click Test"}</h3>
            <p className="muted">
              {lang === "ja"
                ? "1F/2F/3F タップ、TapDrag（ホールド保持）、3本指スワイプ（戻る/進む）の入力を確認できます。"
                : "Test 1F/2F/3F taps, TapDrag button hold, and 3F swipe Back/Forward events."}
            </p>
          </div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setEvents([])}>
            {lang === "ja" ? "ログ消去" : "Clear"}
          </button>
        </div>

        <div
          className={`click-zone ${activeButtons !== 0 ? "is-held" : ""}`}
          onContextMenu={(e) => e.preventDefault()}
          onMouseDown={(e) => {
            e.preventDefault();
            setActiveButtons(e.buttons);
            pushEvent(`DOWN: ${buttonName(e.button)}`);
          }}
          onMouseUp={(e) => {
            e.preventDefault();
            setActiveButtons(e.buttons);
            pushEvent(`UP: ${buttonName(e.button)}`);
          }}
          onMouseLeave={() => setActiveButtons(0)}
        >
          <div className="click-zone-status">
            {activeButtons !== 0
              ? lang === "ja"
                ? `ホールド中 (mask: 0x${activeButtons.toString(16)})`
                : `Button Held (mask: 0x${activeButtons.toString(16)})`
              : lang === "ja"
                ? "ここをタップ / クリック / TapDrag してテスト"
                : "Tap, Click, or TapDrag here to test"}
          </div>
        </div>

        <ul className="event-log">
          {events.length === 0 ? (
            <li className="muted">
              {lang === "ja" ? "まだイベントはありません" : "No events yet"}
            </li>
          ) : (
            events.map((ev) => (
              <li key={ev.id}>
                <span className="event-time">{ev.time}</span>
                <span>{ev.label}</span>
              </li>
            ))
          )}
        </ul>
      </div>
    </div>
  );
}
