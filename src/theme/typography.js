export const fontFamily = "SUIT";

// Editable text uses the font's natural line height so the caret and glyphs fit.
export const formInputTypography = { fontFamily, fontSize: 16, fontWeight: "600" };

export const singleLineInputStyle = {
  paddingVertical: 0,
  textAlignVertical: "center",
  includeFontPadding: true,
};

export const typography = {
  head03Sb: {
    fontFamily,
    fontSize: 20,
    fontStyle: "normal",
    fontWeight: "600",
    lineHeight: 20,
    letterSpacing: -0.2,
  },
  head01Sb: {
    fontFamily,
    fontSize: 20,
    fontStyle: "normal",
    fontWeight: "600",
    lineHeight: 20,
    letterSpacing: -0.2,
  },
  body01Sb: {
    ...formInputTypography,
    lineHeight: 22.4,
  },
  body01R: {
    fontFamily,
    fontSize: 16,
    fontWeight: "400",
    lineHeight: 22.4,
  },
  body02M: {
    fontFamily,
    fontSize: 14,
    fontWeight: "500",
    lineHeight: 19.6,
  },
  body03M: {
    fontFamily,
    fontSize: 13,
    fontWeight: "500",
    lineHeight: 18.2,
  },
  body03R: {
    fontFamily,
    fontSize: 13,
    fontWeight: "400",
    lineHeight: 13,
  },
  caption01M: {
    fontFamily,
    fontSize: 12,
    fontWeight: "500",
    lineHeight: 16.8,
  },
  caption02M: {
    fontFamily,
    fontSize: 11,
    fontWeight: "500",
    lineHeight: 17.6,
  },
  caption01Underline: {
    fontFamily,
    fontSize: 12,
    fontWeight: "500",
    lineHeight: 16.8,
    textDecorationLine: "underline",
  },
};
