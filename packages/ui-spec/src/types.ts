import type { Spec } from "@json-render/core";
import { z } from "zod";

export const CirqueComponentTypeSchema = z.enum([
  "Stack",
  "Section",
  "Metric",
  "Badge",
  "Table",
  "KeyValueList",
  "Text",
]);
export type CirqueComponentType = z.infer<typeof CirqueComponentTypeSchema>;

export const StackPropsSchema = z.object({
  direction: z.enum(["vertical", "horizontal"]).default("vertical"),
  gap: z.enum(["sm", "md", "lg"]).default("md"),
});

export const SectionPropsSchema = z.object({
  title: z.string(),
  subtitle: z.string().optional(),
});

export const MetricPropsSchema = z.object({
  label: z.string(),
  value: z.string(),
  detail: z.string().optional(),
});

export const BadgePropsSchema = z.object({
  label: z.string(),
  tone: z.enum(["neutral", "accent", "warning", "danger"]).default("neutral"),
});

export const TablePropsSchema = z.object({
  headers: z.array(z.string()).min(1),
  rows: z.array(z.array(z.string())),
});

export const KeyValueListPropsSchema = z.object({
  items: z.array(
    z.object({
      label: z.string(),
      value: z.string(),
    }),
  ),
});

export const TextPropsSchema = z.object({
  text: z.string(),
  variant: z.enum(["body", "caption", "code"]).default("body"),
});

const StackElementSchema = z.object({
  type: z.literal("Stack"),
  props: StackPropsSchema,
  children: z.array(z.string()).optional(),
});

const SectionElementSchema = z.object({
  type: z.literal("Section"),
  props: SectionPropsSchema,
  children: z.array(z.string()).optional(),
});

const MetricElementSchema = z.object({
  type: z.literal("Metric"),
  props: MetricPropsSchema,
  children: z.array(z.string()).optional(),
});

const BadgeElementSchema = z.object({
  type: z.literal("Badge"),
  props: BadgePropsSchema,
  children: z.array(z.string()).optional(),
});

const TableElementSchema = z.object({
  type: z.literal("Table"),
  props: TablePropsSchema,
  children: z.array(z.string()).optional(),
});

const KeyValueListElementSchema = z.object({
  type: z.literal("KeyValueList"),
  props: KeyValueListPropsSchema,
  children: z.array(z.string()).optional(),
});

const TextElementSchema = z.object({
  type: z.literal("Text"),
  props: TextPropsSchema,
  children: z.array(z.string()).optional(),
});

export const CirqueUiElementSchema = z.discriminatedUnion("type", [
  StackElementSchema,
  SectionElementSchema,
  MetricElementSchema,
  BadgeElementSchema,
  TableElementSchema,
  KeyValueListElementSchema,
  TextElementSchema,
]);

export type CirqueUiElement = z.infer<typeof CirqueUiElementSchema>;

export interface CirqueUiSpec extends Spec {
  root: string;
  elements: Record<string, CirqueUiElement>;
  state?: Record<string, unknown>;
}

export const CirqueUiSpecSchema = z.object({
  root: z.string().min(1),
  elements: z.record(z.string(), CirqueUiElementSchema),
  state: z.record(z.string(), z.unknown()).optional(),
});
