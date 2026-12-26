import { describe, expect, it } from "vitest";
import { buildProductName, formatPresentation, formatQuantity, nameHasBrand, nameHasQuantity, normalizeUnit } from "@/lib/productNaming";

describe("buildProductName — nombre desde SEPA", () => {
  it("caso de referencia: Yogurísimo 162 g", () => {
    expect(buildProductName({ nombre: "Yogur griego con cereal", marca: "Yogurísimo", cantidad: "162", unidad: "gr" }))
      .toBe("Yogur griego con cereal Yogurísimo 162 g");
  });

  it.each([
    [{ nombre: "Yogur griego Yogurisimo 162 gr", marca: "YOGURISIMO", cantidad: "162.00", unidad: "gr" }, "Yogur griego Yogurisimo 162 gr"],
    [{ nombre: "Gaseosa cola 2,25 L", marca: "Marca X", cantidad: "2.25", unidad: "lt" }, "Gaseosa cola 2,25 L Marca X"],
    [{ nombre: "Galletitas x162", marca: "Dulzura", cantidad: "162", unidad: "gr" }, "Galletitas x162 Dulzura"],
    [{ nombre: "Agua mineral 6x500ml", marca: "Sierra", cantidad: "6", unidad: "un" }, "Agua mineral 6x500ml Sierra"],
  ])("no duplica la cantidad que el nombre ya trae: %j", (ref, expected) => {
    expect(buildProductName(ref)).toBe(expected);
  });

  it("no repite la marca aunque cambien mayúsculas, acentos o espacios", () => {
    expect(buildProductName({ nombre: "Yogur Yogurísimo frutilla", marca: "YOGURISIMO", cantidad: "190", unidad: "g" })).toBe("Yogur Yogurísimo frutilla 190 g");
    expect(buildProductName({ nombre: "Fideos La Campagnola", marca: "LACAMPAGNOLA", cantidad: "500", unidad: "gr" })).toBe("Fideos La Campagnola 500 g");
  });

  it("MAYÚSCULAS → minúsculas con inicial (marca: cada palabra)", () => {
    expect(buildProductName({ nombre: "LECHE ENTERA LARGA VIDA", marca: "LA SERENISIMA", cantidad: "1", unidad: "lt" }))
      .toBe("Leche entera larga vida La Serenisima 1 L");
  });

  it("respeta nombres con mayúsculas y minúsculas mezcladas", () => {
    expect(buildProductName({ nombre: "Café iTalia Blend", marca: "Bonafide", cantidad: "250", unidad: "g" })).toBe("Café iTalia Blend Bonafide 250 g");
  });

  it("multipack en unidades; 1 unidad no se agrega", () => {
    expect(buildProductName({ nombre: "Pilas AA", marca: "Duracell", cantidad: "4", unidad: "un" })).toBe("Pilas AA Duracell x 4 u");
    expect(buildProductName({ nombre: "Esponja", marca: "Mortimer", cantidad: "1", unidad: "un" })).toBe("Esponja Mortimer");
  });

  it("faltantes: sin marca, sin cantidad o con unidad desconocida no inventa nada", () => {
    expect(buildProductName({ nombre: "Pan lactal", marca: null, cantidad: "500", unidad: "gr" })).toBe("Pan lactal 500 g");
    expect(buildProductName({ nombre: "Pan lactal", marca: "Fargo", cantidad: null, unidad: "gr" })).toBe("Pan lactal Fargo");
    expect(buildProductName({ nombre: "Cinta", marca: "Tesa", cantidad: "20", unidad: "mt" })).toBe("Cinta Tesa");
    expect(buildProductName({ nombre: "Cinta", marca: "Tesa", cantidad: "abc", unidad: "gr" })).toBe("Cinta Tesa");
    expect(buildProductName({ nombre: "  Arroz   largo  fino ", marca: " Gallo ", cantidad: "1", unidad: "kg" })).toBe("Arroz largo fino Gallo 1 kg");
  });

  it("no convierte cantidades: 1000 g queda 1000 g", () => {
    expect(buildProductName({ nombre: "Azúcar", marca: "Ledesma", cantidad: "1000", unidad: "gr" })).toBe("Azúcar Ledesma 1000 g");
  });
});

describe("piezas", () => {
  it("normalizeUnit", () => {
    expect(["gr", "GRS", "g", "kg", "KGS", "cc", "ml", "lt", "L", "lts", "un", "unid"].map(normalizeUnit)).toEqual(["g", "g", "g", "kg", "kg", "ml", "ml", "L", "L", "L", "u", "u"]);
    expect(normalizeUnit("mt")).toBeNull();
    expect(normalizeUnit("")).toBeNull();
  });
  it("formatQuantity", () => {
    expect([formatQuantity("162.00"), formatQuantity("1.5"), formatQuantity("2,25"), formatQuantity(0), formatQuantity("x")]).toEqual(["162", "1,5", "2,25", null, null]);
  });
  it("formatPresentation", () => {
    expect(formatPresentation("162", "gr")).toBe("162 g");
    expect(formatPresentation("1.5", "lt")).toBe("1,5 L");
    expect(formatPresentation("6", "un")).toBe("x 6 u");
    expect(formatPresentation("6", "pack")).toBeNull();
  });
  it("nameHasQuantity / nameHasBrand", () => {
    expect(["Yogur 162g", "Yogur 162 GR", "Yogur x162", "Agua 1,5 L", "Pack 6x200"].every(nameHasQuantity)).toBe(true);
    expect(["Yogur griego", "Galletitas 9 de Oro"].some(nameHasQuantity)).toBe(false);
    expect(nameHasBrand("Yogur Yogurísimo", "YOGURISIMO")).toBe(true);
    expect(nameHasBrand("Yogur", "Yogurísimo")).toBe(false);
  });
});
