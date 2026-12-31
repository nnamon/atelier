const FIRST_RETRY_MS = 500;
const MAX_RETRY_MS = 5_000;
const CONNECT_MS = 10_000;
/** The first message can be a whole document. */
const FIRST_ANSWER_MS = 30_000;
export const ANSWER_MS = 8_000;
const TICK_MS = 5_000;
const HEARTBEAT_MS = 25_000;
/** An attempt that takes this long may have begun on a network that is gone. */
const STUCK_MS = 2_000;

interface LiveSocketOptions<Message> {
  open: () => WebSocket;
  /** Asks the server with an ordinary request whether it would accept a socket now. */
  isServerReady: () => Promise<boolean>;
  onOpen?: () => void;
  onMessage: (message: Message) => void;
  /** There is no connection. Called again after each attempt that failed. */
  onDown?: () => void;
}

/**
 * A WebSocket that comes back by itself, after a restart of the server as well as after sleep or a change of network,
 * which can end a connection without either side noticing.
 */
export class LiveSocket<Message> {
  private socket: WebSocket | null = null;
  /** Attempts that failed since the last connection that worked. */
  private failures = 0;
  /** Grows when connections keep timing out: a large document can take minutes on a bad line. */
  private patience = 1;
  private question: Promise<boolean> | null = null;
  private lastHeard = 0;
  private lastTick = Date.now();
  private readonly tick: ReturnType<typeof setInterval>;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private answerTimer?: ReturnType<typeof setTimeout>;

  constructor(private readonly options: LiveSocketOptions<Message>) {
    this.tick = setInterval(this.onTick, TICK_MS);
    document.addEventListener("visibilitychange", this.check);
    window.addEventListener("pageshow", this.check);
    window.addEventListener("online", this.check);
    this.connect();
  }

  close(): void {
    clearTimeout(this.retryTimer);
    clearTimeout(this.answerTimer);
    clearInterval(this.tick);
    document.removeEventListener("visibilitychange", this.check);
    window.removeEventListener("pageshow", this.check);
    window.removeEventListener("online", this.check);
    this.question = null;
    const { socket } = this;
    this.socket = null;
    socket?.close();
  }

  send(data: string): void {
    this.socket?.send(data);
  }

  /** The server has something to answer. When it says nothing at all for this long, the connection is dead. */
  expectAnswer(ms = ANSWER_MS): void {
    this.giveUpAfter(ms * this.patience);
  }

  get isAnswerDue(): boolean {
    return this.answerTimer !== undefined;
  }

  private giveUpAfter(ms: number): void {
    clearTimeout(this.answerTimer);
    this.answerTimer = setTimeout(() => {
      this.patience = Math.min(this.patience * 2, 8);
      const { socket } = this;
      this.onLost();
      socket?.close();
    }, ms);
  }

  private stopWaiting(): void {
    clearTimeout(this.answerTimer);
    this.answerTimer = undefined;
  }

  private connect(): void {
    const previous = this.socket;
    const socket = this.options.open();
    this.socket = socket;
    this.lastHeard = Date.now();
    previous?.close();
    let hasAnswered = false;
    this.giveUpAfter(CONNECT_MS);
    socket.onopen = () => {
      if (this.socket !== socket) return;
      this.ping(FIRST_ANSWER_MS);
      this.options.onOpen?.();
    };
    socket.onmessage = (event) => {
      if (this.socket !== socket) return;
      this.lastHeard = Date.now();
      this.stopWaiting();
      if (!hasAnswered) {
        hasAnswered = true;
        this.failures = 0;
        this.patience = Math.max(1, this.patience / 2);
      }
      this.options.onMessage(JSON.parse(String(event.data)) as Message);
    };
    socket.onclose = () => {
      if (this.socket === socket) this.onLost();
    };
  }

  private onLost(): void {
    this.socket = null;
    this.stopWaiting();
    this.retryLater();
  }

  private retryLater(): void {
    const delay = Math.min(FIRST_RETRY_MS * 2 ** this.failures++, MAX_RETRY_MS);
    clearTimeout(this.retryTimer);
    // Spread out, so that all tabs do not come back at the same moment after a restart.
    this.retryTimer = setTimeout(this.retry, delay * (0.75 + Math.random() / 2));
    this.options.onDown?.();
  }

  private readonly retry = async (): Promise<void> => {
    clearTimeout(this.retryTimer);
    // Firefox makes every socket after a failed one wait longer, up to a minute. A request finds out without that.
    if (this.failures > 1) {
      const question = Promise.race([
        this.options.isServerReady(),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), ANSWER_MS)),
      ]);
      this.question = question;
      const isReady = await question;
      if (this.question !== question) return;
      this.question = null;
      if (!isReady) return this.retryLater();
    }
    this.connect();
  };

  private ping(answerWithin?: number): void {
    this.send(JSON.stringify({ type: "ping" }));
    this.expectAnswer(answerWithin);
  }

  private readonly check = (): void => {
    if (document.visibilityState === "hidden") return;
    const isStuck = this.socket?.readyState === WebSocket.CONNECTING && Date.now() - this.lastHeard > STUCK_MS;
    if (!this.socket || isStuck) {
      this.failures = Math.min(this.failures, 2);
      void this.retry();
    } else if (!this.isAnswerDue) {
      this.ping();
    }
  };

  private readonly onTick = (): void => {
    const now = Date.now();
    // Or the clock was set to another time, and then what was measured with it means nothing.
    const hasSlept = Math.abs(now - this.lastTick) > 3 * TICK_MS;
    this.lastTick = now;
    if (hasSlept || (this.socket && now - this.lastHeard > HEARTBEAT_MS)) this.check();
  };
}
