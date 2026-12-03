export interface BridgeEvent {
  seq: number;
  time: string;
  type: string;
  data: unknown;
}

/** Fixed-size ring buffer of VS Code events that Bob can poll. */
export class EventLog {
  private seq = 0;
  private buf: BridgeEvent[] = [];

  constructor(private readonly capacity = 1000) {}

  push(type: string, data: unknown): void {
    this.buf.push({ seq: ++this.seq, time: new Date().toISOString(), type, data });
    if (this.buf.length > this.capacity) this.buf.splice(0, this.buf.length - this.capacity);
  }

  since(seq: number, limit: number): { events: BridgeEvent[]; lastSeq: number; dropped: boolean } {
    const first = this.buf[0]?.seq ?? this.seq + 1;
    const events = this.buf.filter((e) => e.seq > seq).slice(0, limit);
    return {
      events,
      lastSeq: events.length ? events[events.length - 1].seq : Math.max(seq, this.seq),
      dropped: seq > 0 && seq + 1 < first,
    };
  }
}
