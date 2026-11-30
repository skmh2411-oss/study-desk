import { useLayoutEffect, useRef, useState, type RefObject } from "react";

/** Reveal a non-input destination without opening the software keyboard. */
export function revealElement(
  element: HTMLElement | null,
  block: ScrollLogicalPosition = "start",
) {
  if (!element?.isConnected) return;
  element.focus({ preventScroll: true });
  element.scrollIntoView?.({ block, inline: "nearest", behavior: "auto" });
}

/** Request focus only for an explicit action, never for each draft/autosave update. */
export function useActionFocus<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [request, setRequest] = useState<{
    block: ScrollLogicalPosition;
  } | null>(null);
  useLayoutEffect(() => {
    if (request) revealElement(ref.current, request.block);
  }, [request]);
  const reveal = (block: ScrollLogicalPosition = "start") =>
    setRequest({ block });
  return [ref, reveal] as const;
}

/** For completed previews or a new review question; the key must exclude draft text. */
export function useRevealOnChange(
  key: unknown,
  ref: RefObject<HTMLElement | null>,
) {
  useLayoutEffect(() => {
    if (key !== null && key !== undefined && key !== "")
      revealElement(ref.current);
  }, [key, ref]);
}

interface ReturnPoint {
  trigger: HTMLElement | null;
  key: string | null;
  x: number;
  y: number;
  list: HTMLElement | null;
  listTop: number;
}

/** In-memory only. Preserve the list position as well as the document position. */
export function useReturnPoint() {
  const point = useRef<ReturnPoint | null>(null);
  const [request, setRequest] = useState(0);
  useLayoutEffect(() => {
    if (!request || !point.current) return;
    const saved = point.current;
    if (saved.list?.isConnected) saved.list.scrollTop = saved.listTop;
    const trigger = saved.trigger?.isConnected
      ? saved.trigger
      : saved.key
        ? Array.from(
            document.querySelectorAll<HTMLElement>("[data-focus-key]"),
          ).find((element) => element.dataset.focusKey === saved.key)
        : null;
    const destination = trigger?.matches(":disabled, [aria-disabled='true']")
      ? trigger.closest<HTMLElement>("[tabindex='-1'], main")
      : trigger;
    destination?.focus({ preventScroll: true });
    window.scrollTo({ left: saved.x, top: saved.y, behavior: "auto" });
  }, [request]);
  return {
    capture(source?: HTMLElement) {
      const trigger =
        source ||
        (document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null);
      const list =
        trigger?.closest<HTMLElement>(".notes-list, .scroll-list") || null;
      point.current = {
        trigger,
        key: trigger?.dataset.focusKey || null,
        x: window.scrollX,
        y: window.scrollY,
        list,
        listTop: list?.scrollTop || 0,
      };
    },
    restore() {
      setRequest((n) => n + 1);
    },
  };
}
