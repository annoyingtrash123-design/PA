import { api, today } from "../core";
import { onContextUpdate } from "../services/events";
import { icon } from "../icons";
import { button, card, chip, clear, h, holdButton, iconBtn, toast } from "../ui";
import { addDays, dayMonth, longDay, mondayOf, WEEKDAY_SHORT, weekdayIndex } from "../util/dates";
import { isAtWork, occurrenceTile } from "./occurrence";
import { hasKey } from "../services/cache";
import { runBriefs } from "../services/task-briefs";
import { setTabAway, setTabReset } from "../util/back";
import { openTaskDialog } from "./task-dialog";
import type { Day, Occurrence } from "../types";

let week = "";

export function renderTasks(root: HTMLElement): () => void {
  if (!week) week = mondayOf(today());
  const thisWeek = () => mondayOf(today());

  const draw = () => {
    const y = window.scrollY;
    const days = api<Day[]>("GET", `/api/days?start=${week}&days=7`);
    const end = addDays(week, 6);
    const isThis = week === thisWeek();
    const missed = isThis ? api<Occurrence[]>("GET", "/api/missed") : [];
    const go = (n: number) => {
      week = addDays(week, 7 * n);
      draw();
      window.scrollTo(0, 0);
    };
    const out: (HTMLElement | null)[] = [
      h("div", { class: "row", style: { justifyContent: "flex-end", gap: "8px" } }, briefBtn(draw), button("New task", () => openTaskDialog({ date: today(), onSaved: draw }), { kind: "tonal", icon: "add" })),
      h("div", { class: "weekbar" }, iconBtn("left", "Previous week", () => go(-1)), h("div", { class: "mid" }, h("h2", { class: "title-sm", style: { fontSize: "17px" } }, `${dayMonth(week)} - ${dayMonth(end)}`), h("p", { class: "muted small" }, isThis ? "This week" : week.slice(0, 4))), iconBtn("right", "Next week", () => go(1))),
      isThis ? null : h("div", { class: "row", style: { justifyContent: "center" } }, button("This week", () => { week = thisWeek(); draw(); }, { kind: "outline", icon: "event" })),
      missed.length ? missedCard(missed, draw) : null,
      ...days.map((d) => dayCard(d, draw)),
    ];
    clear(root, ...out);
    window.scrollTo(0, y);
  };

  // the back button first returns to this week
  setTabAway(() => week !== thisWeek());
  setTabReset(() => {
    if (week === thisWeek()) return false;
    week = thisWeek();
    draw();
    return true;
  });
  draw();
  return onContextUpdate(draw);
}

/** "Brief 3 tasks": one AI request for every task waiting for a brief (not counted against the daily summaries). */
function briefBtn(redraw: () => void): HTMLElement | null {
  if (!hasKey()) return null;
  let n = 0;
  try {
    n = api<{ count: number }>("GET", "/api/briefs/count").count;
  } catch {
    return null;
  }
  // always there, so it's clear where briefs come from; with nothing waiting it just says so
  if (!n) return h("span", { class: "muted small", style: { alignSelf: "center" } }, "All tasks briefed");
  const b = button(n === 1 ? "Brief 1 task" : `Brief ${n} tasks`, async () => {
    b.setAttribute("disabled", "");
    b.textContent = "Briefing…";
    try {
      const k = await runBriefs({ auto: false });
      toast(k ? `${k} task${k === 1 ? "" : "s"} briefed` : "Nothing new to brief just now");
    } catch {
      toast("Couldn't brief them just now. Try again later.");
    }
    redraw();
  }, { kind: "outline", icon: "insights" });
  return b;
}

function dayCard(d: Day, redraw: () => void): HTMLElement {
  const isToday = d.date === today();
  const head = h("div", { class: "chips" }, h("span", { class: "day-title" }, longDay(d.date)));
  if (isToday) head.appendChild(chip("Today", { tone: "solid" }));
  if (d.workout) head.appendChild(chip(d.workout.rest ? "Rest" : d.workout.name ?? "Workout", { icon: d.workout.rest ? "leaf" : "gym", tone: d.workout.rest ? "sage" : "lav" }));
  if (d.holiday) head.appendChild(chip(d.holiday, { icon: "star", tone: "sage" }));
  if (d.day_off) head.appendChild(chip("Day off", { icon: "beach", tone: "sage" }));

  const menu = dayMenu(d, redraw);
  const top = h("div", { class: "day-head" }, head, menu, iconBtn("add-circle", "Add task", () => openTaskDialog({ date: d.date, onSaved: redraw }), "lav", 32));
  const body: HTMLElement[] = [top];
  if (!d.items.length && !d.work) body.push(h("p", { class: "muted" }, "Nothing planned"));
  // merge the work band into the timed items by start time
  // untimed Work tasks belong inside the work hours: they sit just under the work band, indented
  const atWork = (o: Occurrence) => isAtWork(o, !!d.work);
  const entries: { key: string; o: Day["items"][number] | null }[] = d.items.map((o) => ({ key: atWork(o) ? `${d.work!.start}:w` : o.time ?? `99:${({ morning: 1, afternoon: 2, evening: 3 } as Record<string, number>)[o.part_of_day ?? ""] ?? 4}`, o }));
  if (d.work) entries.push({ key: d.work.start, o: null });
  entries.sort((a, b) => (a.key === b.key ? (a.o ? 1 : 0) - (b.o ? 1 : 0) : a.key < b.key ? -1 : 1));
  for (const e of entries) {
    if (!e.o) body.push(h("div", { class: "work-band" }, icon("work", 18), `Work ${d.work!.start}-${d.work!.end}`));
    else {
      const tile = occurrenceTile(e.o, redraw, (occ) => openTaskDialog({ date: occ.date, occ, onSaved: redraw }), { workDay: !!d.work });
      if (atWork(e.o)) tile.classList.add("in-work");
      body.push(tile);
    }
  }
  return card(`compact ${isToday ? "raised hl today" : ""}`, ...body);
}

function dayMenu(d: Day, redraw: () => void): HTMLElement {
  const wrap = h("div", { class: "menu" });
  const btn = iconBtn("more", "Day options", () => {
    if (wrap.querySelector(".menu-pop")) return close();
    const pop = h("div", { class: "menu-pop", role: "menu" }, h("button", { type: "button", role: "menuitem", onclick: () => {
      close();
      try {
        d.day_off ? api("DELETE", `/api/days-off/${d.date}`) : api("POST", "/api/days-off", { date: d.date });
        redraw();
      } catch (e) {
        toast((e as Error).message);
      }
    } }, icon(d.day_off ? "event" : "beach", 20), d.day_off ? "Undo day off" : "Mark as day off"));
    // every unfinished one-off task on this day moves to the next day (press and hold, so it can't happen by accident)
    if (d.items.some((o) => !o.done && !o.recurring)) {
      pop.appendChild(
        holdButton("Move unfinished to tomorrow", () => {
          close();
          try {
            const r = api<{ moved: number }>("POST", `/api/days/${d.date}/move-unfinished`);
            toast(r.moved === 1 ? "Moved 1 task to the next day" : `Moved ${r.moved} tasks to the next day`);
            redraw();
          } catch (e) {
            toast((e as Error).message);
          }
        }, { icon: "redo", hint: "Press and hold to move every unfinished task to the next day" }),
      );
    }
    wrap.appendChild(pop);
    setTimeout(() => document.addEventListener("click", close, { once: true }), 0);
  }, "muted");
  const close = () => wrap.querySelector(".menu-pop")?.remove();
  wrap.appendChild(btn);
  return wrap;
}

/** Timed tasks / appointments whose day passed: never moved silently, the user decides. */
function missedCard(items: Occurrence[], redraw: () => void): HTMLElement {
  const act = (fn: () => void) => {
    try {
      fn();
      redraw();
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const rows = items.map((o) =>
    h(
      "div",
      { class: "missed-item" },
      h("div", { class: "occ-title" }, o.title),
      h("div", { class: "occ-sub" }, `was ${WEEKDAY_SHORT[weekdayIndex(o.date)]}${o.time ? ` ${o.time}` : ""}`),
      h(
        "div",
        { class: "chip-row", style: { marginTop: "6px" } },
        button("Move to today", () => act(() => api("POST", `/api/missed/${o.task_id}/today`)), { kind: "tonal", icon: "redo" }),
        button("Reschedule", () => openTaskDialog({ date: o.date, occ: o, onSaved: redraw }), { kind: "outline", icon: "event" }),
        button("Dismiss", () => act(() => api("POST", `/api/missed/${o.task_id}/dismiss`)), { kind: "text" }),
      ),
    ),
  );
  return card("compact missed", h("div", { class: "day-title" }, "Missed"), ...rows);
}
