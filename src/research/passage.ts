/** The shared input of both research actions, from what the person selected in the transcript. */
import type { Meeting, Segment } from "../store/db";
import type { PassageInput } from "./types";

/**
 * The passage from a DOM selection inside the transcript: its text exactly as selected, the segments it touches
 * (their elements carry data-segment-id), their time range, and up to two segments of context on each side.
 */
export function passageFromSelection(selection: Selection | null, meeting: Meeting, segments: Segment[], instructions?: string): PassageInput | null {
  const text = selection?.toString().trim() ?? "";
  if (!selection || !text || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  const ids = segments.filter((s) => {
    const el = document.querySelector(`[data-segment-id="${CSS.escape(s.id)}"]`);
    return el ? range.intersectsNode(el) : false;
  }).map((s) => s.id);
  if (!ids.length) return null;
  const idx = ids.map((id) => segments.findIndex((s) => s.id === id)).sort((a, b) => a - b);
  const first = idx[0]!, last = idx.at(-1)!;
  const join = (list: Segment[]) => list.map((s) => s.text.trim()).filter(Boolean).join(" ");
  return {
    meetingId: meeting.id,
    meetingTitle: meeting.title,
    text,
    segmentIds: ids,
    start: segments[first]!.start,
    end: segments[last]!.end,
    context: { before: join(segments.slice(Math.max(0, first - 2), first)), after: join(segments.slice(last + 1, last + 3)) },
    ...(instructions?.trim() ? { instructions: instructions.trim() } : {}),
  };
}

/** The passage of one whole segment (a line's "Research" button), with the same context as a selection. */
export function passageFromSegment(meeting: Meeting, segments: Segment[], segmentId: string): PassageInput | null {
  const i = segments.findIndex((s) => s.id === segmentId);
  if (i < 0 || !segments[i]!.text.trim()) return null;
  const join = (list: Segment[]) => list.map((s) => s.text.trim()).filter(Boolean).join(" ");
  const s = segments[i]!;
  return { meetingId: meeting.id, meetingTitle: meeting.title, text: s.text.trim(), segmentIds: [s.id], start: s.start, end: s.end, context: { before: join(segments.slice(Math.max(0, i - 2), i)), after: join(segments.slice(i + 1, i + 3)) } };
}
