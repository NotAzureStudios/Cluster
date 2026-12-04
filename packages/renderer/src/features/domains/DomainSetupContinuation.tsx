import { ClusterButton } from "../../components/ClusterButton";
import { DomainsManager } from "./DomainsManager";

/** Finish the domain picked during first-run setup: prove ownership, then connect it. */
export function DomainSetupContinuation({ onRefresh, onClose }: { onRefresh: () => void; onClose: () => void }) {
  return <section className="cluster-panel" aria-label="Finish domain setup">
    <div className="section-heading"><h3>Finish domain setup</h3><ClusterButton variant="quiet" onClick={onClose}>Close</ClusterButton></div>
    <DomainsManager />
    <div className="button-row"><ClusterButton variant="quiet" onClick={onRefresh}>Refresh setup status</ClusterButton></div>
  </section>;
}
