import { useId, useMemo, useState } from "react";
import * as client from "../client";
import { canDeleteSiteFolderFromDisk } from "../sitesPath";
import type { SiteDetails } from "../types";
import { BusyLabel, ModalProgress } from "./AsyncModal";
import { Modal } from "./Modal";

export type DeleteAllSitesModalProps = {
  sites: SiteDetails[];
  managedSitesRoot?: string | null;
  onClose: () => void;
  onDeleted: (warnings: string[]) => void;
};

/** Confirm wipe of every DevStack site — disk delete opt-in + path-gated. */
export function DeleteAllSitesModal({
  sites,
  managedSitesRoot = null,
  onClose,
  onDeleted,
}: DeleteAllSitesModalProps) {
  const titleId = useId();
  const [removeFromDevstack, setRemoveFromDevstack] = useState(true);
  const [dropDatabase, setDropDatabase] = useState(false);
  const [deleteFolder, setDeleteFolder] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteResult, setDeleteResult] = useState<{
    warnings: string[];
  } | null>(null);

  const deletableFolders = useMemo(
    () =>
      sites.filter((d) =>
        canDeleteSiteFolderFromDisk(
          d.absolutePath,
          managedSitesRoot,
          d.canDeleteFolder,
        ),
      ),
    [sites, managedSitesRoot],
  );
  const externalFolders = useMemo(
    () =>
      sites.filter(
        (d) =>
          !canDeleteSiteFolderFromDisk(
            d.absolutePath,
            managedSitesRoot,
            d.canDeleteFolder,
          ),
      ),
    [sites, managedSitesRoot],
  );
  const withDb = sites.filter((d) => d.databaseName || d.site.databaseName);

  const finish = (warnings: string[]) => {
    onDeleted(warnings);
  };

  return (
    <Modal
      onClose={() => {
        if (deleteBusy) return;
        if (deleteResult) {
          finish(deleteResult.warnings);
          return;
        }
        onClose();
      }}
      busy={deleteBusy}
      labelledBy={titleId}
      testId="delete-all-sites-modal"
      initialFocus="[data-autofocus]"
      wide
    >
      <h3 id={titleId}>
        {deleteResult
          ? "All sites removed"
          : `Delete all ${sites.length} site${sites.length === 1 ? "" : "s"}?`}
      </h3>
      {deleteResult ? (
        <>
          <p className="muted" style={{ marginTop: 0 }}>
            Sites were removed from DevStack configuration.
          </p>
          {deleteResult.warnings.length ? (
            <div
              className="error-banner modal-inline-error"
              data-testid="delete-all-warnings"
            >
              {deleteResult.warnings.join(" · ")}
            </div>
          ) : (
            <p className="hint" data-testid="delete-all-ok">
              No warnings.
            </p>
          )}
          <div className="modal-actions">
            <button
              type="button"
              className="btn btn-primary"
              data-autofocus
              data-testid="delete-all-done"
              onClick={() => finish(deleteResult.warnings)}
            >
              Done
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="muted" style={{ marginTop: 0 }}>
            This removes every site from DevStack. Folders outside{" "}
            <code className="mono">devstack_sites</code> (including{" "}
            <code className="mono">~/Sites</code>, MAMP PRO, and WAMP) are never
            deleted from disk.
          </p>
          {deleteBusy ? (
            <ModalProgress
              progress={{
                jobId: "delete-all-sites",
                phase: "delete",
                message: "Removing sites…",
                bytes: 0,
                total: null,
                percent: null,
              }}
            />
          ) : null}
          {deleteError ? (
            <div className="error-banner modal-inline-error">{deleteError}</div>
          ) : null}
          <fieldset className="modal-fieldset" disabled={deleteBusy}>
            <label className="modal-check-row">
              <input
                type="checkbox"
                checked={removeFromDevstack}
                data-testid="delete-all-opt-devstack"
                onChange={(e) => setRemoveFromDevstack(e.target.checked)}
              />
              <span className="modal-check-copy">
                <strong className="modal-check-title">Remove from DevStack</strong>
                <span className="modal-check-desc">
                  {sites.length} site{sites.length === 1 ? "" : "s"} — vhosts,
                  hosts, certs, per-site meta
                </span>
              </span>
            </label>
            <label
              className={`modal-check-row${withDb.length === 0 ? " is-disabled" : ""}`}
            >
              <input
                type="checkbox"
                checked={dropDatabase}
                disabled={withDb.length === 0}
                data-testid="delete-all-opt-database"
                onChange={(e) => setDropDatabase(e.target.checked)}
              />
              <span className="modal-check-copy">
                <strong className="modal-check-title">Drop databases and DB users</strong>
                <span className="modal-check-desc">
                  {withDb.length
                    ? `${withDb.length} database${withDb.length === 1 ? "" : "s"}`
                    : "No databases recorded"}
                </span>
              </span>
            </label>
            <label
              className={`modal-check-row${
                deletableFolders.length === 0 ? " is-disabled" : ""
              }`}
            >
              <input
                type="checkbox"
                checked={deletableFolders.length > 0 && deleteFolder}
                disabled={deletableFolders.length === 0}
                data-testid="delete-all-opt-folder"
                onChange={(e) => setDeleteFolder(e.target.checked)}
              />
              <span className="modal-check-copy">
                <strong className="modal-check-title">
                  Delete managed site folders from disk
                </strong>
                <span className="modal-check-desc">
                  {deletableFolders.length
                    ? `${deletableFolders.length} folder${
                        deletableFolders.length === 1 ? "" : "s"
                      } inside devstack_sites (unchecked by default)`
                    : "No folders inside devstack_sites — external paths will only be unregistered"}
                </span>
              </span>
            </label>
          </fieldset>

          {deleteFolder && deletableFolders.length > 0 ? (
            <div data-testid="delete-all-folder-list">
              <p className="hint" style={{ marginBottom: 6 }}>
                Will permanently delete:
              </p>
              <ul className="mono" style={{ fontSize: 12, paddingLeft: 18 }}>
                {deletableFolders.map((d) => (
                  <li key={d.site.id} style={{ wordBreak: "break-all" }}>
                    {d.absolutePath}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {externalFolders.length > 0 ? (
            <div data-testid="delete-all-external-list">
              <p className="hint" style={{ marginBottom: 6 }}>
                Kept on disk (removed from DevStack only):
              </p>
              <ul className="mono" style={{ fontSize: 12, paddingLeft: 18 }}>
                {externalFolders.map((d) => (
                  <li key={d.site.id} style={{ wordBreak: "break-all" }}>
                    {d.absolutePath}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="modal-actions">
            <button
              type="button"
              className="btn btn-install"
              disabled={deleteBusy}
              data-autofocus
              onClick={onClose}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-danger-solid"
              disabled={deleteBusy || !removeFromDevstack || sites.length === 0}
              data-testid="delete-all-confirm"
              onClick={() => {
                setDeleteBusy(true);
                setDeleteError(null);
                void client
                  .deleteAllSites({
                    removeFromDevstack,
                    dropDatabase: withDb.length > 0 && dropDatabase,
                    deleteFolder: deletableFolders.length > 0 && deleteFolder,
                  })
                  .then((r) => {
                    setDeleteResult({ warnings: r.warnings ?? [] });
                  })
                  .catch((e) =>
                    setDeleteError(e instanceof Error ? e.message : String(e)),
                  )
                  .finally(() => setDeleteBusy(false));
              }}
            >
              <BusyLabel
                busy={deleteBusy}
                idle="Delete all sites"
                busyText="Deleting…"
              />
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}
