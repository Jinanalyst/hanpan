// Seconds, for the bomb hunt rooms and bots. Tests move it forward to play a whole match in a moment.
let skew = 0;
export const now = () => performance.now() / 1000 + skew;
export const advance = s => { skew += s; };
