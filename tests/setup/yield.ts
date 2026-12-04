/**
 * Lets each test worker answer the test runner between tests. A core's work on the in-memory
 * vault resolves its promises at once, so a long file can run for a minute without the worker
 * ever reaching its message queue; vitest then times out its own progress call ("Timeout calling
 * onTaskUpdate", after 60 s) although every test passed. Yielding to the event loop before each
 * test reads the runner's replies in time.
 */
import { beforeEach } from "vitest";

// A short timer, not setImmediate: the loop then passes through its I/O phase, where the
// runner's replies are read, before the next test starts.
beforeEach(() => new Promise<void>((resolve) => setTimeout(resolve, 2)));
