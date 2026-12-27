type Reservation = { token: symbol; timestamp: number };

export class ChatRateLimiter {
    private readonly entries = new Map<string, Reservation[]>();
    private requestsSinceSweep = 0;

    constructor(
        private readonly limit = 5,
        private readonly windowMs = 10_000,
        private readonly maxUsers = 20_000,
        private readonly sweepEvery = 256
    ) {}

    reserve(userId: string, now = Date.now()): symbol | null {
        const recent = (this.entries.get(userId) ?? [])
            .filter(entry => now - entry.timestamp < this.windowMs);
        if (recent.length === 0) this.entries.delete(userId);
        else this.entries.set(userId, recent);

        this.requestsSinceSweep++;
        if (this.requestsSinceSweep >= this.sweepEvery || this.entries.size >= this.maxUsers) {
            this.prune(now);
            this.requestsSinceSweep = 0;
        }

        if (recent.length >= this.limit) return null;
        if (!this.entries.has(userId) && this.entries.size >= this.maxUsers) return null;

        const token = Symbol(userId);
        recent.push({ token, timestamp: now });
        this.entries.set(userId, recent);
        return token;
    }

    release(userId: string, token: symbol) {
        const recent = this.entries.get(userId);
        if (!recent) return;
        const remaining = recent.filter(entry => entry.token !== token);
        if (remaining.length === 0) this.entries.delete(userId);
        else this.entries.set(userId, remaining);
    }

    size() {
        return this.entries.size;
    }

    private prune(now: number) {
        for (const [userId, entries] of this.entries) {
            const recent = entries.filter(entry => now - entry.timestamp < this.windowMs);
            if (recent.length === 0) this.entries.delete(userId);
            else this.entries.set(userId, recent);
        }
    }
}

export function isMatchChatOpen(status: string) {
    return status !== "COMPLETED";
}
