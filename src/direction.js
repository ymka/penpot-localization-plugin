// Direction detection, RTL metadata I/O, direction inference, and text direction planning.
function createDirection({ isValidId, isComponentMainInstance, rtlMetadata, allPageShapes }) {
  const RTL_METADATA_KEY = "localization.rtl.v1";
  const PAGE_DIRECTION_KEY = "localization.page-direction.v1";
  const RTL_BASE_LANGUAGES = new Set([
    "ar", "ckb", "dv", "fa", "he", "ps", "sd", "ug", "ur", "yi"
  ]);
  const RTL_SCRIPT_SUBTAGS = new Set([
    "adlm", "arab", "hebr", "mand", "nkoo", "rohg", "syrc", "thaa"
  ]);

  function oppositeDirection(direction) {
    return direction === "rtl" ? "ltr" : "rtl";
  }

  function isRtlLanguage(language) {
    const subtags = language.toLowerCase().split("-");
    let index = 1;
    if (subtags[0].length <= 3) {
      // Up to three optional 3-letter BCP-47 extlang subtags may precede a script subtag.
      while (index < subtags.length && index <= 3 && /^[a-z]{3}$/.test(subtags[index])) {
        index += 1;
      }
    }
    const script = index < subtags.length && /^[a-z]{4}$/.test(subtags[index]) ? subtags[index] : null;
    if (script) return RTL_SCRIPT_SUBTAGS.has(script);
    return RTL_BASE_LANGUAGES.has(subtags[0]);
  }

  function readRtlMetadata(shape) {
    if (!shape || typeof shape.getPluginData !== "function") return null;
    return rtlMetadata.decode(shape.getPluginData(RTL_METADATA_KEY));
  }

  function inspectRtlMetadata(shape) {
    try {
      return { metadata: readRtlMetadata(shape), invalid: false };
    } catch (error) {
      return { metadata: null, invalid: true };
    }
  }

  function writeRtlMetadata(shape, section, value) {
    if (!shape || typeof shape.getPluginData !== "function"
        || typeof shape.setPluginData !== "function") {
      throw new Error("RTL metadata is unavailable.");
    }
    rtlMetadata.validateSection(value, section);
    const current = readRtlMetadata(shape) || { version: 1 };
    current[section] = value;
    shape.setPluginData(RTL_METADATA_KEY, JSON.stringify(current));
    if (!sameRecord(readRtlMetadata(shape)?.[section], value)) {
      throw new Error("RTL metadata readback failed.");
    }
  }

  function readPageDirection(page) {
    if (typeof page.getPluginData !== "function") return "";
    const value = page.getPluginData(PAGE_DIRECTION_KEY);
    if (value === null || value === undefined || value === "" || value === "auto") return "";
    if (!isDirection(value) && (typeof value !== "string" || !/^pending:(ltr|rtl):(ltr|rtl)$/.test(value))) {
      throw new Error("Invalid saved page direction.");
    }
    return value;
  }

  function writePageDirection(page, direction) {
    page.setPluginData(PAGE_DIRECTION_KEY, direction || "auto");
    if (readPageDirection(page) !== direction) throw new Error("Page direction readback failed.");
  }

  function textStyleValues(layer) {
    if (![null, "ltr", "rtl"].includes(layer.direction)
        || ![null, "left", "right", "center", "justify"].includes(layer.align)) {
      throw new Error("Unsupported text direction or alignment.");
    }
    return { direction: layer.direction, align: layer.align };
  }

  function rtlTextStyle(values, explicit = false) {
    return {
      direction: "rtl",
      align: explicit && values.direction === "rtl" ? values.align : swapHorizontal(values.align)
    };
  }

  function inferDirection(values) {
    const directions = new Set();
    for (const value of values) {
      if (value === null || value === undefined || value === "unknown") continue;
      directions.add(value);
    }
    if (directions.has("mixed") || directions.has("ltr") && directions.has("rtl")) return "mixed";
    if (directions.size === 1) {
      const [direction] = directions;
      if (isDirection(direction)) return direction;
    }
    return "unknown";
  }

  function inferLayoutDirection(layers, shapes) {
    const managedDirections = new Set();
    for (const shape of shapes) {
      const section = inspectRtlMetadata(shape).metadata?.layout;
      if (section && section.active !== "baseline") {
        const baseline = section.baselineDirection || "ltr";
        managedDirections.add(section.active === "rtl" ? oppositeDirection(baseline) : "mixed");
      }
    }
    if (managedDirections.size) return inferDirection(managedDirections);
    return inferDirection(layers.map(layer => {
      try {
        if (isComponentMainInstance(layer)) return "unknown";
        const direction = layer.direction;
        const previous = inspectRtlMetadata(layer).metadata?.textStyle;
        // Language Apply can change the text on a page without mirroring its layout.
        return previous?.active === "rtl" && direction === previous.lastWritten.direction
          ? previous.baseline.direction : direction;
      } catch (error) {
        return "unknown";
      }
    }));
  }

  function inspectActiveRtlMetadata(context, includeDirection = false) {
    let restoreAvailable = false;
    let layoutMirrored = false;
    let complete = true;
    const directions = [];
    for (const page of context.pages) {
      let shapes;
      let remembered;
      try {
        remembered = readPageDirection(page.proxy);
        if (remembered) restoreAvailable = true;
        if (remembered && !isDirection(remembered)) complete = false;
      } catch (error) {
        complete = false;
      }
      try {
        shapes = allPageShapes(page.proxy);
      } catch (error) {
        complete = false;
        directions.push(isDirection(remembered) ? remembered : "unknown");
        continue;
      }
      if (includeDirection) {
        let direction = isDirection(remembered) ? remembered : "unknown";
        if (remembered === "") {
          try {
            const layers = page.proxy.findShapes({ type: "text" }).filter(layer => {
              try {
                return !isComponentMainInstance(layer);
              } catch (error) {
                return false;
              }
            });
            const text = inferDirection(layers.map(layer => layer.direction));
            direction = inferDirection([text, inferLayoutDirection(layers, shapes)]);
          } catch (error) {
            // Keep the direction unknown when the host cannot inspect the page.
          }
        }
        directions.push(direction);
      }
      for (const shape of shapes) {
        const { metadata } = inspectRtlMetadata(shape);
        if (!metadata) continue;
        if (metadata.textStyle && metadata.textStyle.active !== "baseline") {
          restoreAvailable = true;
        }
        if (metadata.layout && metadata.layout.active !== "baseline") {
          restoreAvailable = true;
          if (metadata.layout.active === "rtl") layoutMirrored = true;
          if (metadata.layout.active.startsWith("pending-")) complete = false;
        }
      }
    }
    return { restoreAvailable, layoutMirrored, complete, direction: inferDirection(directions) };
  }

  function planTextDirection(pageId, layer, direction, result) {
    try {
      if (isComponentMainInstance(layer)) {
        result.mainComponentSkipped += 1;
      } else if (!isValidId(layer.id)) {
        result.failed += 1;
      } else if (layer.direction === "mixed" || layer.align === "mixed") {
        result.skipped += 1;
      } else {
        const { metadata, invalid } = inspectRtlMetadata(layer);
        if (invalid) {
          result.styleConflicts += 1;
          result.styleMetadataConflicts += 1;
          return;
        }
        const current = textStyleValues(layer);
        if (current.direction === null) {
          result.styleUnsupported += 1;
          return;
        }
        const section = metadata?.textStyle;
        const activeSection = section && section.active !== "baseline" ? section : null;
        if (current.direction === direction && !activeSection) return;
        const targetActive = activeSection?.baseline.direction === direction ? "baseline" : direction;
        const planned = rtlMetadata.planTransition(activeSection, "textStyle", current,
          rtlTextStyle(current, true), targetActive);
        if (planned.conflict) result.styleConflicts += 1;
        else if (planned.operation) result.styleOperations.push({
          pageId, shapeId: layer.id, ...planned.operation
        });
      }
    } catch (error) {
      result.failed += 1;
      result.styleFailed += 1;
      console.error("Cannot plan text direction.");
    }
  }

  return {
    oppositeDirection,
    isRtlLanguage,
    readRtlMetadata,
    inspectRtlMetadata,
    writeRtlMetadata,
    readPageDirection,
    writePageDirection,
    textStyleValues,
    rtlTextStyle,
    inferDirection,
    inferLayoutDirection,
    inspectActiveRtlMetadata,
    planTextDirection
  };
}
