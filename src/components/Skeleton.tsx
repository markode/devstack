/** Lightweight skeleton placeholders — never block the view with a spinner alone. */
export function Skeleton({
  width = "100%",
  height = 16,
  className = "",
  radius = 8,
}: {
  width?: number | string;
  height?: number | string;
  className?: string;
  radius?: number;
}) {
  return (
    <span
      className={`skeleton ${className}`}
      style={{ width, height, borderRadius: radius }}
      aria-hidden
      data-testid="skeleton"
    />
  );
}

export function SitesListSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="sites-list-skel" data-testid="sites-list-skeleton">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="sites-list-skel-row">
          <Skeleton width={8} height={8} radius={99} />
          <Skeleton width="55%" height={14} />
          <Skeleton width={52} height={12} />
        </div>
      ))}
    </div>
  );
}

export function SiteDetailSkeleton() {
  return (
    <div className="site-detail-skel" data-testid="site-detail-skeleton">
      <Skeleton width="40%" height={28} />
      <Skeleton width="60%" height={14} />
      <div style={{ marginTop: 24 }}>
        {Array.from({ length: 5 }, (_, i) => (
          <div key={i} className="kv-skel-row">
            <Skeleton width={120} height={14} />
            <Skeleton width="45%" height={14} />
          </div>
        ))}
      </div>
    </div>
  );
}

export function ServicesHubSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div className="svc-hub-skel" data-testid="services-skeleton">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="svc-hub-skel-row">
          <Skeleton width={36} height={36} radius={9} />
          <div style={{ flex: 1 }}>
            <Skeleton width="30%" height={14} />
            <Skeleton width="50%" height={12} />
          </div>
          <Skeleton width={72} height={28} radius={8} />
        </div>
      ))}
    </div>
  );
}
