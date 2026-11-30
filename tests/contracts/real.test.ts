/**
 * The real core (src/workers/core) against the contract suite, on a synthetic export imported
 * into an in-memory vault: the same tests the mock passes.
 */
import { vi } from "vitest";
import { MemoryFs } from "@/store/fs";
import { openMeridian } from "@/workers/core/meridian";
import { makeReal, REAL_PENDING } from "./real-core";
import { contractSuite } from "./suite";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

contractSuite("real", ({ seed }) => makeReal(seed), { makeEmpty: () => openMeridian({ fs: new MemoryFs() }), pending: REAL_PENDING });
