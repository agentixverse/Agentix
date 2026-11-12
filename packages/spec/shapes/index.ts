/**
 * Every shape the docs name, by its schema id. A new shape is one file in this folder and one line here.
 */
import type { z } from "zod";
import { Block } from "./block";
import { Answer } from "./composer.answer";
import { CheckResult } from "./composer.check";
import { Event } from "./composer.event";
import { Rooms } from "./composer.rooms";
import { ThresholdResult } from "./composer.threshold";
import { Connection } from "./connection";
import { Group } from "./group";
import { SpotOrder } from "./spot.order";
import { Strategy } from "./strategy";

export const SHAPES: Record<string, z.ZodType> = {
  "spot.order": SpotOrder,
  strategy: Strategy,
  connection: Connection,
  block: Block,
  group: Group,
  "composer.check": CheckResult,
  "composer.rooms": Rooms,
  "composer.event": Event,
  "composer.answer": Answer,
  "composer.threshold": ThresholdResult,
};
