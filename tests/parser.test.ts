import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import {
  extractActions,
  extractLinks,
  flattenDSL,
  parseDSL,
  resolveDataPath,
  formatValue,
} from "../lib/parser/dsl";

describe("SafiriDSL parser", () => {
  it("returns plain text unchanged when no tags present", () => {
    const nodes = parseDSL("just words");
    assert.equal(flattenDSL(nodes), "just words");
  });

  it("parses <safiri:link>", () => {
    const nodes = parseDSL(`open <safiri:link to="/trips/A1">the trip</safiri:link>.`);
    const links = extractLinks(nodes);
    assert.deepEqual(links, ["/trips/A1"]);
    assert.match(flattenDSL(nodes), /the trip/);
  });

  it("parses <safiri:action> as self-closing", () => {
    const nodes = parseDSL(
      `<safiri:action call="approve" subject="TRV-1" label="Approve"/>`,
    );
    const actions = extractActions(nodes);
    assert.equal(actions.length, 1);
    assert.equal(actions[0].call, "approve");
    assert.equal(actions[0].subject, "TRV-1");
  });

  it("parses <safiri:data> with format", () => {
    const text = `Total <safiri:data path="trip.totalZar" format="zar"/>.`;
    const nodes = parseDSL(text);
    const data = nodes.find((n) => n.type === "data");
    assert.ok(data && data.type === "data");
    if (data.type === "data") {
      assert.equal(data.path, "trip.totalZar");
      assert.equal(data.format, "zar");
    }
  });

  it("formats values", () => {
    assert.equal(formatValue(38240, "zar"), "R 38 240");
    assert.equal(formatValue(0.74, "pct"), "74%");
    assert.equal(formatValue(2024, "count"), "2 024");
  });

  it("resolves dotted paths", () => {
    const ctx = { trip: { totalZar: 38240, destination: "CPT" } };
    assert.equal(resolveDataPath(ctx, "trip.totalZar"), 38240);
    assert.equal(resolveDataPath(ctx, "trip.destination"), "CPT");
    assert.equal(resolveDataPath(ctx, "trip.missing"), undefined);
  });

  it("parses <safiri:choice> options", () => {
    const nodes = parseDSL(
      `<safiri:choice prompt="Business?" options="yes:Business,no:Personal"/>`,
    );
    const choice = nodes.find((n) => n.type === "choice");
    if (choice?.type === "choice") {
      assert.equal(choice.options.length, 2);
      assert.equal(choice.options[0].value, "yes");
      assert.equal(choice.options[0].label, "Business");
    } else {
      assert.fail("no choice node");
    }
  });

  it("parses <safiri:card> with nested DSL inside", () => {
    const nodes = parseDSL(
      `<safiri:card kind="confirmation" title="Booked">Total <safiri:data path="trip.totalZar" format="zar"/></safiri:card>`,
    );
    const card = nodes.find((n) => n.type === "card");
    if (card?.type === "card") {
      const inner = card.children.find((c) => c.type === "data");
      assert.ok(inner);
    } else {
      assert.fail("no card node");
    }
  });

  it("falls back gracefully on unknown tags", () => {
    const nodes = parseDSL(`<safiri:unicorn>boom</safiri:unicorn>`);
    // The renderer never crashes — unknown tag becomes raw text.
    assert.ok(flattenDSL(nodes).length > 0);
  });

  it("survives 100 random parses without throwing", () => {
    const samples = [
      `Trip <safiri:link to="/trips/A">A</safiri:link>`,
      `<safiri:action call="x" subject="y" label="z"/>`,
      `**bold** *italic* \`code\``,
      `<safiri:data path="a.b.c" format="zar"/>`,
      `<safiri:badge tone="rose">No</safiri:badge>`,
      `<safiri:choice prompt="?" options="a,b,c"/>`,
      `<safiri:card kind="info" title="t">body</safiri:card>`,
      `mix <safiri:agent name="Booking-04A" status="done">done</safiri:agent> text`,
      ``,
      `no tags here at all just regular text 12345`,
    ];
    for (let i = 0; i < 100; i++) {
      const text = samples[i % samples.length];
      const nodes = parseDSL(text);
      flattenDSL(nodes);
      extractLinks(nodes);
      extractActions(nodes);
    }
  });
});
