// Event bus for broadcasting events to tRPC subscription clients

type EventData = { type: string; payload?: unknown };
type Subscriber = (event: EventData) => void;

const subscribers = new Set<Subscriber>();

export function subscribe(handler: Subscriber): () => void {
  subscribers.add(handler);
  return () => {
    subscribers.delete(handler);
  };
}

export function broadcastEvent(event: EventData) {
  for (const subscriber of subscribers) {
    try {
      subscriber(event);
    } catch {
      // Ignore errors from individual subscribers
    }
  }
}
