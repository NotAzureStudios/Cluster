import { useMemo, useState } from "react";
import { CLUSTER_ERROR_CODES } from "@cluster/shared";
import { ClusterEmptyState } from "../../components/ClusterEmptyState";
import { ClusterSearchField } from "../../components/ClusterSearchField";

/** Lookup for the codes shown on error screens, beside the API reference. */
export function ErrorCodeReference() {
  const [query, setQuery] = useState("");
  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return CLUSTER_ERROR_CODES;
    return CLUSTER_ERROR_CODES.filter((item) => [item.code, item.title, item.message, item.action, item.severity, String("httpStatus" in item ? item.httpStatus : "")].join(" ").toLowerCase().includes(needle));
  }, [query]);

  return <div className="adx-api adx-errors">
    <div className="adx-api__bar">
      <ClusterSearchField className="adx-api__search" placeholder={`Search ${CLUSTER_ERROR_CODES.length} error codes`} value={query} onChange={(event) => setQuery(event.target.value)} aria-label="Search error codes" />
    </div>
    <ul>
      {rows.map((item) => <li key={item.code} data-severity={item.severity}>
        <code>{item.code}</code>
        <span className="adx-errors__status">{"httpStatus" in item ? item.httpStatus : "Client"}</span>
        <span><b>{item.title}</b><small>{item.message} {item.action}</small></span>
        <small>{item.retryable ? "Retryable" : "Review first"}</small>
      </li>)}
    </ul>
    {!rows.length ? <ClusterEmptyState compact kind="empty" title="No matches" description="" /> : null}
  </div>;
}
