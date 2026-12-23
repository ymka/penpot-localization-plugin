// Session text recovery journal and restore planning/execution.
function createRecovery({
  rtlMetadata,
  direction,
  layoutMirror,
  allPageShapes,
  hasMixedTextStyle,
  recordPageFailure,
  executeMutation
}) {
  const recoveryJournal = new Map();

  function getFileJournal(fileId, create = false) {
    let fileJournal = recoveryJournal.get(fileId);
    if (!fileJournal && create) {
      fileJournal = new Map();
      recoveryJournal.set(fileId, fileJournal);
    }
    return fileJournal || null;
  }

  function getPageJournal(fileId, pageId, create = false) {
    const fileJournal = getFileJournal(fileId, create);
    if (!fileJournal) return null;
    let pageJournal = fileJournal.get(pageId);
    if (!pageJournal && create) {
      pageJournal = new Map();
      fileJournal.set(pageId, pageJournal);
    }
    return pageJournal || null;
  }

  function hasRecovery(context) {
    const fileJournal = getFileJournal(context.fileId);
    if (!fileJournal) return false;
    if (context.scope === "file") {
      return [...fileJournal.values()].some(pageJournal => pageJournal.size > 0);
    }
    const pageJournal = fileJournal.get(context.currentPageId);
    return Boolean(pageJournal && pageJournal.size > 0);
  }

  function recordRecovery(operation, actualText) {
    const pageJournal = getPageJournal(operation.fileId, operation.pageId, true);
    const previous = pageJournal.get(operation.shapeId);
    pageJournal.set(operation.shapeId, {
      originalText: previous && previous.lastWrittenText === operation.before
        ? previous.originalText : operation.before,
      lastWrittenText: actualText
    });
  }

  function removeRecovery(fileId, pageId, shapeId) {
    const fileJournal = getFileJournal(fileId);
    const pageJournal = fileJournal && fileJournal.get(pageId);
    if (!pageJournal) return;
    pageJournal.delete(shapeId);
    if (!pageJournal.size) fileJournal.delete(pageId);
    if (!fileJournal.size) recoveryJournal.delete(fileId);
  }

  function planRestore(context) {
    const fileJournal = getFileJournal(context.fileId);
    const pages = new Map(context.pages.map(page => [page.id, page.proxy]));
    const result = {
      pageCount: context.pages.length,
      targeted: 0,
      skipped: 0,
      conflicts: 0,
      styleConflicts: 0,
      styleMetadataConflicts: 0,
      layoutConflicts: 0,
      layoutMetadataConflicts: 0,
      metadataConflicts: 0,
      layoutSkipped: 0,
      layoutUnsupported: 0,
      layoutSubtreesSkipped: 0,
      styleFailed: 0,
      layoutFailed: 0,
      layoutFailureReasons: layoutMirror.createLayoutFailureReasons(),
      missingTargets: 0,
      failed: 0,
      failedPages: 0,
      failedPageIds: new Set(),
      blockedPageIds: new Set(),
      operations: [],
      styleOperations: [],
      layoutOperations: [],
      pageOperations: []
    };
    if (fileJournal) {
      const journalPages = context.scope === "file"
        ? [...fileJournal.entries()]
        : [[context.currentPageId, fileJournal.get(context.currentPageId)]];
      for (const [pageId, pageJournal] of journalPages) {
        if (!pageJournal) continue;
        const page = pages.get(pageId);
        if (!page) {
          result.targeted += pageJournal.size;
          result.missingTargets += pageJournal.size;
          continue;
        }
        for (const [shapeId, entry] of pageJournal.entries()) {
          result.targeted += 1;
          try {
            const layer = page.getShapeById(shapeId);
            if (!layer) {
              result.missingTargets += 1;
              continue;
            }
            const currentText = layer.characters;
            if (currentText !== entry.lastWrittenText) {
              result.conflicts += 1;
            } else if (hasMixedTextStyle(layer)) {
              result.skipped += 1;
            } else {
              result.operations.push({
                fileId: context.fileId,
                pageId,
                shapeId,
                before: currentText,
                after: entry.originalText
              });
            }
          } catch (error) {
            result.failed += 1;
            console.error("Cannot inspect a recovery target.");
          }
        }
      }
    }
    for (const page of context.pages) {
      const issuesBefore = layoutMirror.managedIssues(result);
      let shapes;
      try {
        shapes = allPageShapes(page.proxy);
      } catch (error) {
        recordPageFailure(result, page.id);
        continue;
      }
      try {
        const previous = direction.readPageDirection(page.proxy);
        if (previous) result.pageOperations.push({ pageId: page.id, previous });
      } catch (error) {
        recordPageFailure(result, page.id);
      }
      for (const shape of shapes) {
        const inspected = direction.inspectRtlMetadata(shape);
        if (inspected.invalid) {
          result.metadataConflicts += 1;
          continue;
        }
        try {
          const metadata = inspected.metadata;
          for (const [sectionName, kind, destination] of [
            ["textStyle", "style", result.styleOperations],
            ["layout", "layout", result.layoutOperations]
          ]) {
            const section = metadata && metadata[sectionName];
            if (!section || section.active === "baseline") continue;
            if (section.parentId && section.parentId !== shape.parent?.id) {
              result.layoutConflicts += 1;
              continue;
            }
            const current = layoutMirror.managedValues(shape, section.lastWritten, kind);
            const planned = rtlMetadata.planTransition(section, sectionName, current,
              section.rtlTarget, "baseline");
            if (planned.conflict) {
              if (kind === "style") result.styleConflicts += 1;
              else result.layoutConflicts += 1;
            } else if (planned.operation) {
              destination.push({
                pageId: page.id, shapeId: shape.id, ...planned.operation,
                ...(kind === "layout" ? { depth: layoutMirror.layoutDepth(shape) } : {})
              });
            }
          }
        } catch (error) {
          result.failed += 1;
          console.error("Cannot plan RTL recovery metadata.");
        }
      }
      if (layoutMirror.managedIssues(result) > issuesBefore) result.blockedPageIds.add(page.id);
    }
    result.layoutOperations.sort((left, right) => left.depth - right.depth);
    return result;
  }

  function executeRestore(context, plan) {
    const execution = { restored: 0, stylesRestored: 0, layoutsRestored: 0, historyFailed: false };
    return executeMutation(context, plan, execution, target => {
      const { proxy: page, pageOperation } = target;
      for (const operation of target.operations) {
        try {
          const layer = page.getShapeById(operation.shapeId);
          if (!layer) {
            plan.missingTargets += 1;
            continue;
          }
          if (layer.characters !== operation.before) {
            plan.conflicts += 1;
            continue;
          }
          if (hasMixedTextStyle(layer)) {
            plan.skipped += 1;
            continue;
          }
          layer.characters = operation.after;
          if (layer.characters === operation.after) {
            execution.restored += 1;
            removeRecovery(operation.fileId, operation.pageId, operation.shapeId);
          } else {
            plan.failed += 1;
          }
        } catch (error) {
          plan.failed += 1;
          console.error("Cannot restore a text layer.");
        }
      }
      const issuesBefore = layoutMirror.managedIssues(plan);
      execution.stylesRestored += layoutMirror.executeManagedOperations(
        page, target.styleOperations, "style", plan
      );
      execution.layoutsRestored += layoutMirror.executeManagedOperations(
        page, target.layoutOperations, "layout", plan
      );
      if (pageOperation && !plan.blockedPageIds.has(target.id)
          && issuesBefore === layoutMirror.managedIssues(plan)) {
        try {
          if (direction.readPageDirection(page) !== pageOperation.previous) {
            throw new Error("Page direction changed.");
          }
          direction.writePageDirection(page, "");
        } catch (error) {
          recordPageFailure(plan, target.id);
        }
      }
    });
  }

  return {
    hasRecovery,
    recordRecovery,
    planRestore,
    executeRestore
  };
}
