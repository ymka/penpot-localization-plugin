// Layout mirroring planning and managed RTL property reads/writes.
function createLayoutMirror({
  isValidId,
  isComponentMainInstance,
  rtlMetadata,
  direction,
  allPageShapes,
  recordPageFailure
}) {
  const LAYOUT_FAILURE_REASONS = [
    "alignment", "constraints", "flexDirection", "margins",
    "metadata", "padding", "position", "target"
  ];
  const MAX_LAYOUT_DEPTH = 128;

  function createLayoutFailureReasons() {
    return Object.fromEntries(LAYOUT_FAILURE_REASONS.map(reason => [reason, 0]));
  }

  function addLayoutCandidate(candidates, shape, current, rtlTarget) {
    if (!isValidId(shape && shape.id)) return;
    let candidate = candidates.get(shape.id);
    if (!candidate) {
      candidate = { shape, current: {}, rtlTarget: {} };
      candidates.set(shape.id, candidate);
    }
    Object.assign(candidate.current, current);
    Object.assign(candidate.rtlTarget, rtlTarget);
  }

  function addManagedLayoutValue(current, rtlTarget, field, before, after) {
    if (!rtlMetadata.validManagedValue(field, before) || !rtlMetadata.validManagedValue(field, after)) {
      return false;
    }
    current[field] = before;
    rtlTarget[field] = after;
    return true;
  }

  function recordLayoutSkip(result, type) {
    result.layoutSkipped += 1;
    if (type === "subtree") result.layoutSubtreesSkipped += 1;
    else result.layoutUnsupported += 1;
  }

  function layoutFailureReason(field) {
    if (["flexAlignItems", "flexJustifyContent", "alignSelf"].includes(field)) return "alignment";
    if (field === "constraintsHorizontal") return "constraints";
    if (field === "flexDir") return "flexDirection";
    if (["leftMargin", "rightMargin"].includes(field)) return "margins";
    if (["flexLeftPadding", "flexRightPadding"].includes(field)) return "padding";
    if (field === "x" || field === "parentOffsetX") return "position";
    if (field === "metadata") return "metadata";
    return "target";
  }

  function recordManagedFailure(plan, kind, field) {
    plan.failed += 1;
    if (kind === "style") {
      plan.styleFailed += 1;
      return;
    }
    plan.layoutFailed += 1;
    plan.layoutFailureReasons[layoutFailureReason(field)] += 1;
  }

  function managedIssues(plan) {
    return plan.failed + plan.styleConflicts + plan.layoutConflicts + (plan.metadataConflicts || 0);
  }

  function isComponentManaged(shape) {
    return isComponentMainInstance(shape)
      || (typeof shape.isComponentInstance === "function" && shape.isComponentInstance())
      || (typeof shape.isComponentCopyInstance === "function" && shape.isComponentCopyInstance());
  }

  function layoutDepth(shape) {
    const ancestors = new Set();
    for (let parent = shape.parent; parent; parent = parent.parent) {
      if (ancestors.has(parent.id) || ancestors.size >= MAX_LAYOUT_DEPTH) {
        throw new Error("Invalid layout hierarchy.");
      }
      ancestors.add(parent.id);
    }
    return ancestors.size;
  }

  function collectMirroredLayout(shape, candidates, result, visited = new Set(), depth = 0) {
    if (depth > MAX_LAYOUT_DEPTH) {
      throw new Error("Invalid layout hierarchy.");
    }
    if (!shape || isComponentManaged(shape)) {
      recordLayoutSkip(result, "subtree");
      return;
    }
    if (shape.grid) {
      recordLayoutSkip(result, "subtree");
      return;
    }
    if (isValidId(shape.id)) {
      if (visited.has(shape.id)) {
        throw new Error("Invalid layout hierarchy.");
      }
      visited.add(shape.id);
    }
    addLayoutCandidate(candidates, shape, {}, {});
    const flex = shape.flex;
    if (flex) {
      const current = {};
      const rtlTarget = {};
      let unsupported = false;
      unsupported = !addManagedLayoutValue(current, rtlTarget, "flexDir",
        flex.dir, swapHorizontal(flex.dir)) || unsupported;
      const validPadding = rtlMetadata.validManagedValue("flexLeftPadding", flex.leftPadding)
        && rtlMetadata.validManagedValue("flexRightPadding", flex.rightPadding);
      if (validPadding) {
        addManagedLayoutValue(current, rtlTarget, "flexLeftPadding",
          flex.leftPadding, flex.rightPadding);
        addManagedLayoutValue(current, rtlTarget, "flexRightPadding",
          flex.rightPadding, flex.leftPadding);
      } else {
        unsupported = true;
      }
      if (flex.dir === "row" || flex.dir === "row-reverse") {
        if (flex.justifyContent !== undefined && flex.justifyContent !== null) {
          unsupported = !addManagedLayoutValue(current, rtlTarget, "flexJustifyContent",
            flex.justifyContent, swapHorizontal(flex.justifyContent)) || unsupported;
        }
      }
      if (flex.dir === "column" || flex.dir === "column-reverse") {
        unsupported = !addManagedLayoutValue(current, rtlTarget, "flexAlignItems",
          flex.alignItems, swapHorizontal(flex.alignItems)) || unsupported;
      }
      if (Object.keys(current).length) {
        addLayoutCandidate(candidates, shape, current, rtlTarget);
      }
      if (unsupported) {
        recordLayoutSkip(result, "unsupported");
      }
    }
    if (!Array.isArray(shape.children)) return;
    for (const child of shape.children) {
      if (!child || isComponentMainInstance(child)) {
        recordLayoutSkip(result, "subtree");
        continue;
      }
      if (isValidId(child.id) && visited.has(child.id)) {
        throw new Error("Invalid layout hierarchy.");
      }
      const current = {};
      const rtlTarget = {};
      const layoutChild = child.layoutChild;
      if (layoutChild && layoutChild.marginType === "multiple") {
        const validMargins = rtlMetadata.validManagedValue("leftMargin", layoutChild.leftMargin)
          && rtlMetadata.validManagedValue("rightMargin", layoutChild.rightMargin);
        if (validMargins) {
          addManagedLayoutValue(current, rtlTarget, "leftMargin",
            layoutChild.leftMargin, layoutChild.rightMargin);
          addManagedLayoutValue(current, rtlTarget, "rightMargin",
            layoutChild.rightMargin, layoutChild.leftMargin);
        } else {
          recordLayoutSkip(result, "unsupported");
        }
      }
      if (layoutChild && flex && (flex.dir === "column" || flex.dir === "column-reverse")) {
        if (!addManagedLayoutValue(current, rtlTarget, "alignSelf",
          layoutChild.alignSelf, swapHorizontal(layoutChild.alignSelf))) {
          recordLayoutSkip(result, "unsupported");
        }
      }
      const reflectPosition = !flex || (layoutChild && layoutChild.absolute === true);
      if (reflectPosition) {
        const finiteGeometry = [child.x, child.width, shape.x, shape.width].every(Number.isFinite);
        const offset = finiteGeometry ? child.x - shape.x : NaN;
        if (!finiteGeometry
            || !addManagedLayoutValue(current, rtlTarget, "parentOffsetX", offset,
              shape.width - offset - child.width)) {
          recordLayoutSkip(result, "unsupported");
        } else if (!addManagedLayoutValue(current, rtlTarget, "constraintsHorizontal",
          child.constraintsHorizontal, swapHorizontal(child.constraintsHorizontal))) {
          recordLayoutSkip(result, "unsupported");
        }
      }
      if (Object.keys(current).length) {
        addLayoutCandidate(candidates, child, current, rtlTarget);
      }
      collectMirroredLayout(child, candidates, result, visited, depth + 1);
    }
  }

  function managedValues(shape, fields, kind, parentOrigin) {
    const result = {};
    for (const field of Object.keys(fields)) {
      if (kind === "style") result[field] = shape[field];
      else if (field === "flexDir") result[field] = shape.flex && shape.flex.dir;
      else if (field === "flexAlignItems") result[field] = shape.flex && shape.flex.alignItems;
      else if (field === "flexJustifyContent") result[field] = shape.flex && shape.flex.justifyContent;
      else if (field === "flexLeftPadding") result[field] = shape.flex && shape.flex.leftPadding;
      else if (field === "flexRightPadding") result[field] = shape.flex && shape.flex.rightPadding;
      else if (field === "parentOffsetX") {
        const parentX = parentOrigin ?? shape.parent?.x;
        const expectedOffset = fields[field];
        result[field] = sameRecord(shape.x, parentX + expectedOffset)
          ? expectedOffset : shape.x - parentX;
      } else if (["leftMargin", "rightMargin", "alignSelf"].includes(field)) {
        result[field] = shape.layoutChild && shape.layoutChild[field];
      } else result[field] = shape[field];
    }
    return result;
  }

  function setManagedValues(shape, values, kind, parentOrigin) {
    for (const [field, value] of Object.entries(values)) {
      if (kind === "style") shape[field] = value;
      else if (field === "flexDir") shape.flex.dir = value;
      else if (field === "flexAlignItems") shape.flex.alignItems = value;
      else if (field === "flexJustifyContent") shape.flex.justifyContent = value;
      else if (field === "flexLeftPadding") shape.flex.leftPadding = value;
      else if (field === "flexRightPadding") shape.flex.rightPadding = value;
      else if (field === "parentOffsetX") shape.x = parentOrigin + value;
      else if (["leftMargin", "rightMargin", "alignSelf"].includes(field)) {
        shape.layoutChild[field] = value;
      } else shape[field] = value;
    }
  }

  function planLayout(page, targetDirection, sourceDirection, result, rememberedPageDirection = false) {
    const candidates = new Map();
    const visited = new Set();
    try {
      const boards = page.proxy.findShapes({ type: "board" });
      if (!Array.isArray(boards)) throw new Error("Invalid shape result.");
      for (const board of boards) {
        if (board && board.parent && page.proxy.root
            && board.parent.id === page.proxy.root.id) {
          collectMirroredLayout(board, candidates, result, visited, 0);
        }
      }
    } catch (error) {
      recordPageFailure(result, page.id);
      console.error("Cannot inspect page layout.");
      return;
    }
    for (const candidate of candidates.values()) {
      try {
        const { metadata, invalid } = direction.inspectRtlMetadata(candidate.shape);
        if (invalid) {
          result.layoutConflicts += 1;
          result.layoutMetadataConflicts += 1;
          continue;
        }
        const section = metadata?.layout;
        const activeSection = section && section.active !== "baseline" ? section : null;
        const baselineDirection = activeSection
          ? activeSection.baselineDirection || "ltr"
          : (section && rememberedPageDirection ? section.baselineDirection || "ltr" : sourceDirection);
        const active = targetDirection === baselineDirection ? "baseline" : "rtl";
        const shape = candidate.shape;
        const fields = activeSection ? Object.keys(activeSection.baseline) : Object.keys(candidate.current)
          .filter(field => !sameRecord(candidate.current[field], candidate.rtlTarget[field]));
        if (!fields.length) continue;
        const parentId = fields.includes("parentOffsetX") ? shape.parent?.id : undefined;
        if (fields.includes("parentOffsetX") && !isValidId(parentId)
            || activeSection?.parentId && activeSection.parentId !== parentId) {
          result.layoutConflicts += 1;
          continue;
        }
        const current = managedValues(shape, activeSection?.lastWritten
          ?? Object.fromEntries(fields.map(field => [field, candidate.current[field]])), "layout");
        const rtlTarget = Object.fromEntries(fields.map(field => {
          let target = candidate.rtlTarget[field];
          if (field === "x" && Object.hasOwn(candidate.rtlTarget, "parentOffsetX")) {
            target = shape.parent.x + candidate.rtlTarget.parentOffsetX;
          }
          return [field, target ?? activeSection?.rtlTarget[field]];
        }));
        const planned = rtlMetadata.planTransition(activeSection, "layout", current, rtlTarget,
          active, baselineDirection === "rtl" ? baselineDirection : undefined, parentId);
        if (planned.conflict) {
          result.layoutConflicts += 1;
        } else if (planned.operation) {
          result.layoutOperations.push({
            pageId: page.id,
            shapeId: candidate.shape.id,
            ...planned.operation
          });
        }
      } catch (error) {
        result.failed += 1;
        console.error("Cannot plan directional layout.");
      }
    }
  }

  function planPageDirection(page, layers, targetDirection, result) {
    const previous = direction.readPageDirection(page.proxy);
    if (typeof page.proxy.getPluginData !== "function"
        || typeof page.proxy.setPluginData !== "function") {
      throw new Error("Page direction storage is unavailable.");
    }
    const inferred = (isDirection(previous) ? previous : previous.split(":")[1])
      || direction.inferLayoutDirection(layers, allPageShapes(page.proxy));
    const source = isDirection(inferred) ? inferred : direction.oppositeDirection(targetDirection);
    planLayout(page, targetDirection, source, result, Boolean(previous));
    if (result.failedPageIds.has(page.id)) return null;
    return {
      pageId: page.id,
      previous,
      direction: targetDirection,
      pending: `pending:${source}:${targetDirection}`
    };
  }

  function executeManagedOperations(page, operations, kind, plan) {
    let changed = 0;
    let encounteredFailure = false;
    const parentOrigins = new Map();
    for (const operation of operations) {
      try {
        const shape = page.getShapeById(operation.shapeId);
        if (!shape) {
          plan.failed += 1;
          continue;
        }
        const parentId = operation.metadata.parentId;
        const parent = parentId ? shape.parent : null;
        if (parentId && parent?.id !== parentId) {
          plan.layoutConflicts += 1;
          continue;
        }
        // Child writes can temporarily move a group's bounds. Anchor all siblings to its initial x.
        if (parent && !parentOrigins.has(parentId)) parentOrigins.set(parentId, parent.x);
        const parentOrigin = parentOrigins.get(parentId);
        const current = managedValues(shape, operation.current, kind, parentOrigin);
        if (!sameRecord(current, operation.current)) {
          if (kind === "style") plan.styleConflicts += 1;
          else plan.layoutConflicts += 1;
          continue;
        }
        const sectionName = kind === "style" ? "textStyle" : "layout";
        const pendingMetadata = {
          ...operation.metadata,
          active: `pending-${operation.metadata.active}`
        };
        try {
          direction.writeRtlMetadata(shape, sectionName, pendingMetadata);
        } catch (error) {
          recordManagedFailure(plan, kind, "metadata");
          encounteredFailure = true;
          continue;
        }
        let changedAny = false;
        let propertyFailed = false;
        if (!sameRecord(current, operation.target)) {
          for (const [field, value] of Object.entries(operation.target)) {
            try {
              const fieldTarget = { [field]: value };
              const fieldCurrent = managedValues(shape, fieldTarget, kind, parentOrigin);
              if (sameRecord(fieldCurrent, fieldTarget)) continue;
              setManagedValues(shape, fieldTarget, kind, parentOrigin);
              if (!sameRecord(managedValues(shape, fieldTarget, kind, parentOrigin), fieldTarget)) {
                throw new Error("Managed property readback failed.");
              }
              changedAny = true;
            } catch (error) {
              recordManagedFailure(plan, kind, field);
              encounteredFailure = true;
              propertyFailed = true;
            }
          }
          if (changedAny) changed += 1;
          if (!sameRecord(managedValues(shape, operation.target, kind, parentOrigin), operation.target)) {
            if (!propertyFailed) recordManagedFailure(plan, kind, "target");
            encounteredFailure = true;
            continue;
          }
        }
        try {
          direction.writeRtlMetadata(shape, sectionName, operation.metadata);
        } catch (error) {
          recordManagedFailure(plan, kind, "metadata");
          encounteredFailure = true;
        }
      } catch (error) {
        recordManagedFailure(plan, kind, "target");
        encounteredFailure = true;
      }
    }
    if (encounteredFailure) {
      if (kind === "style") {
        console.error(`Some RTL text style updates were skipped (${plan.styleFailed}).`);
      } else {
        const details = LAYOUT_FAILURE_REASONS
          .filter(reason => plan.layoutFailureReasons[reason] > 0)
          .map(reason => `${reason}: ${plan.layoutFailureReasons[reason]}`)
          .join(", ");
        console.error(`Some RTL layout updates were skipped (${details}).`);
      }
    }
    return changed;
  }

  return {
    createLayoutFailureReasons,
    managedIssues,
    layoutDepth,
    planPageDirection,
    managedValues,
    executeManagedOperations
  };
}
