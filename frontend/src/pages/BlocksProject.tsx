/**
 * Blocks Project Detail Page: shows a single project's info, connected repos,
 * and actions (connect repo, trigger build, deploy).
 */
import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, ExternalLink, FolderGit2, Plus, Rocket, Settings, Check, Link2 } from "lucide-react";
import { Button, Card, EmptyState, PageHeader } from "@/ui/kit";
import { getActiveProject, setActiveProject, clearActiveProject } from "@/blocks/activeProject";
import { useSession } from "@/blocks/session";
import { blocksApiHeaders } from "@/components/blocksProject/blocksLink";
import { useProjectList } from "@/blocks/projects";
import { useCreateProjectOnce } from "@/blocks/projects/mutations";
import { newRequestId } from "@/blocks/fn";
import { useT } from "@/i18n";

interface ProjectEnv {
  name: string;
  tenantId: string;
  tenantGroupId: string;
  environment: string;
  domain?: string;
  applications?: Array<{ domain?: string; cookieDomain?: string }>;
  resources?: Array<{ resourceId?: string; name?: string; link?: string }>;
  createdDate?: string;
}

export default function BlocksProject() {
  const { id = "" } = useParams<{ id: string }>();
  const t = useT();
  const navigate = useNavigate();
  const userId = useSession((s) => s.profile?.userId ?? "");
  // the Factory project linked to this Blocks project (Project.BlocksOsProjectRef), from the normal project list
  const factoryList = useProjectList();
  const linked = factoryList.data?.find((p) => p.blocksOsProjectRef?.trim() === id) ?? null;
  const { create: createFactory, isPending: creatingFactory } = useCreateProjectOnce();
  const openRequest = useRef<string | null>(null);
  const [openFailed, setOpenFailed] = useState(false);
  const location = useLocation();
  const currentTab = location.pathname.endsWith("/build") ? "build" : location.pathname.endsWith("/deploy") ? "deploy" : location.pathname.endsWith("/settings") ? "settings" : location.pathname.endsWith("/analysis") ? "analysis" : "overview";
  const [project, setProject] = useState<ProjectEnv | null>(null);
  const [loading, setLoading] = useState(true);
  const [githubAuthed, setGithubAuthed] = useState<boolean | null>(null);
  const [repos, setRepos] = useState<Array<{ id: number; full_name: string; html_url: string; description?: string }>>([]);
  const [loadingRepos, setLoadingRepos] = useState(false);
  const [addingRepo, setAddingRepo] = useState(false);
  const [repoMsg, setRepoMsg] = useState("");
  const [selectedRepos, setSelectedRepos] = useState<Set<string>>(new Set());
  const [repoSearch, setRepoSearch] = useState("");
  const [connectedRepos, setConnectedRepos] = useState<Array<{ name: string; link: string }>>([]);

  // Ensure active project is set
  useEffect(() => {
    const active = getActiveProject();
    if (!active || active.tenantGroupId !== id) {
      // Fetch project info to set active context
      fetch("/api/blocks-project/list?page=0&pageSize=100", { credentials: "include", headers: blocksApiHeaders() })
        .then((r) => r.json())
        .then((data) => {
          const groups = Array.isArray(data) ? data : [];
          const group = groups.find((g: { tenantGroupId: string }) => g.tenantGroupId === id);
          if (group?.projects?.[0]) {
            const p = group.projects[0];
            setActiveProject({ tenantGroupId: id, tenantId: p.tenantId || `D${id}`, name: p.name, domain: p.applications?.[0]?.domain });
            setProject({ ...p, tenantGroupId: id, resources: group.resources || [] });
          }
        })
        .catch(() => {})
        .finally(() => setLoading(false));
    } else {
      setLoading(false);
    }
  }, [id]);

  // Check GitHub authorization status
  useEffect(() => {
    if (!userId) { setGithubAuthed(false); return; }
    fetch(`/api/github/status/${encodeURIComponent(userId)}`, { credentials: "include", headers: blocksApiHeaders() })
      .then((r) => r.json())
      .then((data: { connected?: boolean }) => setGithubAuthed(data.connected === true))
      .catch(() => setGithubAuthed(false));
  }, [userId]);

  // Connect GitHub via MADP BFF's /api/github/connect (creates state + returns OAuth URL)
  const connectGithub = async () => {
    if (!userId) return;
    const popup = window.open("about:blank", "github-oauth", "width=600,height=700,popup=yes");
    try {
      const res = await fetch("/api/github/connect", {
        method: "POST", credentials: "include",
        headers: blocksApiHeaders(true),
        body: JSON.stringify({ userId }),
      });
      const data = await res.json() as { url?: string; error?: string };
      if (data.url && popup) {
        popup.location.href = data.url;
      } else { popup?.close(); return; }
    } catch { popup?.close(); return; }
    const poll = setInterval(() => {
      try {
        if (popup?.closed) { clearInterval(poll); setGithubAuthed(true); return; }
        const loc = popup?.location?.href;
        if (loc && loc.includes("/api/github/callback")) {
          clearInterval(poll); setGithubAuthed(true);
          setTimeout(() => { try { popup?.close(); } catch {} }, 1500);
        }
      } catch { /* cross-origin */ }
    }, 500);
    setTimeout(() => clearInterval(poll), 300_000);
  };

  // Load repos when GitHub is connected
  const loadRepos = async () => {
    if (!userId) { setRepos([]); setLoadingRepos(false); return; }
    setLoadingRepos(true);
    try {
      const res = await fetch(`/api/github/repos/${encodeURIComponent(userId)}`, { headers: blocksApiHeaders(), credentials: "include" });
      const data = await res.json();
      const rawRepos = data?.repos || data?.data?.items || (Array.isArray(data) ? data : []);
      const items = rawRepos.map((r: Record<string, unknown>) => ({
        id: String(r.fullName || r.full_name || `${r.owner}/${r.name}` || r.id || ""),
        full_name: String(r.fullName || r.full_name || `${r.owner}/${r.name}` || ""),
        html_url: `https://github.com/${r.fullName || r.full_name || `${r.owner}/${r.name}`}`,
        description: String(r.description || ""),
      }));
      setRepos(items);
    } catch { setRepos([]); }
    finally { setLoadingRepos(false); }
  };

  // Add selected repos as assets
  const addSelectedRepos = async () => {
    if (selectedRepos.size === 0) return;
    setRepoMsg("");
    for (const fullName of selectedRepos) {
      const repo = repos.find((r) => r.full_name === fullName);
      if (!repo) continue;
      try {
        await fetch("/api/blocks-project/add-asset", {
          method: "POST", credentials: "include",
          headers: blocksApiHeaders(true),
          body: JSON.stringify({
            tenantGroupId: id,
            resource: { resourceId: String(repo.id), name: repo.full_name, link: repo.html_url },
          }),
        });
      } catch { /* continue */ }
    }
    // Add to local connected repos list
    const newRepos = [...selectedRepos].map((fullName) => {
      const repo = repos.find((r) => r.full_name === fullName);
      return { name: fullName, link: repo?.html_url || `https://github.com/${fullName}` };
    });
    setConnectedRepos((prev) => [...prev, ...newRepos]);
    setRepoMsg(t("project.blocksPage.reposConnected", "{count} repositories connected.", { count: selectedRepos.size }));
    setSelectedRepos(new Set());
    setAddingRepo(false);
  };

  // Load project details
  useEffect(() => {
    if (project) return;
    const active = getActiveProject();
    if (active && active.tenantGroupId === id) {
      setProject({ name: active.name, tenantId: active.tenantId, tenantGroupId: id, environment: "dev", domain: active.domain });
      setLoading(false);
    }
  }, [id, project]);

  /** Opens the linked Factory project; only a Blocks project without one gets a new Factory project, linked to it. */
  const openAnalysis = () => {
    if (linked) { clearActiveProject(); navigate(`/p/${linked.id}/business`); return; }
    if (!factoryList.isSuccess || creatingFactory) return;
    setOpenFailed(false);
    openRequest.current ??= newRequestId();
    createFactory({ name: (project?.name || getActiveProject()?.name || "").trim() || undefined, projectType: "greenfield" }, openRequest.current).then(
      async (r) => {
        // Link this existing Blocks OS project to the new Factory project (the server checks both belong to the person).
        const linked = await fetch("/api/blocks-project/link", {
          method: "POST", credentials: "include", headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ madpProjectId: r.project.id, tenantId: id }),
        }).then((x) => x.ok).catch(() => false);
        if (!linked) { setOpenFailed(true); return; }
        openRequest.current = null; clearActiveProject(); navigate(`/p/${r.project.id}/business`);
      },
      () => setOpenFailed(true),
    );
  };

  if (loading) {
    return <div className="h-64 animate-pulse rounded-card bg-surface2" />;
  }

  const name = project?.name || getActiveProject()?.name || t("project.blocksPage.untitled", "Project");
  const domain = project?.applications?.[0]?.domain || project?.domain || getActiveProject()?.domain || "";
  const tenantId = project?.tenantId || getActiveProject()?.tenantId || "";

  return (
    <div className="pb-6">
      <div className="mb-4">
        <button type="button" onClick={() => { clearActiveProject(); navigate("/projects"); }} className="inline-flex items-center gap-1.5 text-[13px] font-medium text-ink2 hover:text-accent">
          <ArrowLeft size={14} /> {t("project.blocksPage.back", "Back to projects")}
        </button>
      </div>

      <PageHeader title={name}
        subtitle={domain ? <a href={domain} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-ink2 hover:text-accent"><ExternalLink size={13} /> {domain.replace("https://", "")}</a> : t("project.blocksPage.tenant", "Tenant: {id}", { id: tenantId })}
        actions={
          <div className="flex items-center gap-2">
            <Button variant="secondary" icon={<Settings size={16} />} onClick={() => navigate(`/project/${id}/settings`)}>{t("project.blocksPage.settings", "Settings")}</Button>
            <Button variant="primary" icon={<Rocket size={16} />} onClick={() => navigate(`/project/${id}/deploy`)}>{t("project.blocksPage.deploy", "Deploy")}</Button>
            <Button variant="primary" disabled={creatingFactory || (!linked && !factoryList.isSuccess)} onClick={openAnalysis}>
              {creatingFactory ? t("project.blocksPage.opening", "Opening…") : t("project.blocksPage.openAnalysis", "Open analysis")}
            </Button>
          </div>
        }
      />

      {openFailed && (
        <p role="alert" className="mb-4 text-[13px] font-medium text-danger">
          {t("project.blocksPage.openFailed", "The project could not be opened. Please try again.")}
        </p>
      )}

      {/* Project Info */}
      <div className="mb-5 grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Card className="p-4">
          <div className="text-[12px] font-medium text-ink3">{t("project.blocksPage.environment", "Environment")}</div>
          <div className="mt-1 text-[15px] font-medium">{project?.environment || "dev"}</div>
        </Card>
        <Card className="p-4">
          <div className="text-[12px] font-medium text-ink3">{t("project.blocksPage.tenantGroup", "Tenant group")}</div>
          <div className="mt-1 truncate text-[13px] font-mono">{id}</div>
        </Card>
        <Card className="p-4">
          <div className="text-[12px] font-medium text-ink3">{t("project.blocksPage.tenantId", "Tenant ID")}</div>
          <div className="mt-1 truncate text-[13px] font-mono">{tenantId}</div>
        </Card>
      </div>

      {/* Project Tabs */}
      <nav className="mb-5 flex gap-1 rounded-block bg-surface2 p-1">
        {[
          { key: "overview", label: t("project.blocksPage.tabOverview", "Overview"), to: `/project/${id}` },
          { key: "analysis", label: t("project.blocksPage.tabAnalysis", "Analysis"), to: `/project/${id}/analysis` },
          { key: "build", label: t("project.blocksPage.tabBuild", "Build & deploy"), to: `/project/${id}/build` },
          { key: "settings", label: t("project.blocksPage.tabSettings", "Settings"), to: `/project/${id}/settings` },
        ].map((tab) => (
          <button key={tab.key} type="button" onClick={() => navigate(tab.to)}
            className={`rounded-block px-4 py-2 text-[13px] font-medium transition ${currentTab === tab.key ? "bg-surface text-ink shadow-card" : "text-ink3 hover:text-ink"}`}>
            {tab.label}
          </button>
        ))}
      </nav>

      {/* GitHub Connection */}
      <Card title={t("project.blocksPage.github", "GitHub connection")} icon={<Link2 size={18} />} className="mb-5">
        {githubAuthed === null && <p className="text-[13px] text-ink3">{t("project.blocksPage.githubChecking", "Checking GitHub…")}</p>}
        {githubAuthed === true && !addingRepo && (
          <div className="flex items-center justify-between">
            <p className="flex items-center gap-2 text-[14px] text-green-600"><Check size={16} /> {t("project.blocksPage.githubConnected", "GitHub connected")}</p>
            <div className="flex gap-2">
              <Button variant="secondary" icon={<Plus size={16} />} onClick={() => { setAddingRepo(true); void loadRepos(); }}>{t("project.blocksPage.addRepo", "Add repository")}</Button>
            </div>
          </div>
        )}
        {githubAuthed === false && !addingRepo && (
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <p className="text-[14px] text-ink2">{t("project.blocksPage.githubConnectText", "Connect your GitHub account to see your repositories.")}</p>
              <Button variant="primary" icon={<Link2 size={16} />} onClick={() => { void connectGithub(); }}>{t("project.blocksPage.githubConnect", "Connect GitHub")}</Button>
            </div>
            <button type="button" onClick={() => { setAddingRepo(true); void loadRepos(); }} className="text-[13px] text-accent hover:underline text-left">
              {t("project.blocksPage.loadReposAnyway", "Already connected? Show my repositories")}
            </button>
          </div>
        )}
      </Card>

      {/* Connected Repos */}
      <Card title={t("project.blocksPage.connectedRepos", "Connected repositories")} icon={<FolderGit2 size={18} />} className="mb-5">
        {(() => {
          const allRepos = [...(project?.resources || []), ...connectedRepos];
          if (allRepos.length === 0 && !addingRepo) {
            return <EmptyState
              title={t("project.blocksPage.noRepos", "No repositories connected")}
              text={githubAuthed ? t("project.blocksPage.noReposConnected", "Choose \"Add repository\" above to connect one.") : t("project.blocksPage.noReposGithub", "Connect GitHub first, then add repositories.")}
            />;
          }
          return allRepos.map((r, i) => (
            <div key={i} className="flex items-center justify-between rounded-block bg-surface2 p-3 mb-2">
              <a href={r.link} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 text-[14px] text-ink hover:text-accent">
                <FolderGit2 size={16} /> {r.name}
              </a>
              <Button variant="secondary" size="sm" icon={<Rocket size={14} />} onClick={() => navigate(`/project/${id}/build`)}>{t("project.blocksPage.build", "Build")}</Button>
            </div>
          ));
        })()}

        {/* Repo picker */}
        {addingRepo && (
          <div className="mt-3">
            {loadingRepos && <p className="text-[13px] text-ink3">{t("project.blocksPage.reposLoading", "Loading your repositories…")}</p>}
            {!loadingRepos && repos.length === 0 && <p className="text-[13px] text-ink3">{t("project.blocksPage.reposNone", "No repositories found. Try connecting GitHub again.")}</p>}
            {!loadingRepos && repos.length > 0 && (
              <div>
                <input type="text" value={repoSearch} onChange={(e) => setRepoSearch(e.target.value)}
                  placeholder={t("project.blocksPage.reposSearch", "Search repositories…")}
                  className="mb-2 w-full rounded-block border border-line bg-surface px-3 py-2 text-[14px] outline-none focus:ring-2 focus:ring-accent" />
              <div className="max-h-[300px] overflow-y-auto space-y-1 rounded-block border border-line p-2">
                {repos.filter((r) => !repoSearch || r.full_name.toLowerCase().includes(repoSearch.toLowerCase())).map((r) => (
                  <label key={r.id} className="flex cursor-pointer items-center gap-3 rounded-block p-2 hover:bg-surface2">
                    <input type="checkbox" checked={selectedRepos.has(r.full_name)}
                      onChange={(e) => {
                        const next = new Set(selectedRepos);
                        e.target.checked ? next.add(r.full_name) : next.delete(r.full_name);
                        setSelectedRepos(next);
                      }}
                      className="h-4 w-4 rounded border-line accent-accent" />
                    <div className="min-w-0 flex-1">
                      <span className="block truncate text-[14px] font-medium">{r.full_name}</span>
                      {r.description && <span className="block truncate text-[12px] text-ink3">{r.description}</span>}
                    </div>
                  </label>
                ))}
              </div>
              </div>
            )}
            <div className="mt-3 flex items-center gap-2">
              <Button variant="primary" disabled={selectedRepos.size === 0} onClick={() => { void addSelectedRepos(); }}>
                {selectedRepos.size > 0 ? t("project.blocksPage.connectCount", "Connect {count}", { count: selectedRepos.size }) : t("project.blocksPage.connect", "Connect")}
              </Button>
              <Button variant="ghost" onClick={() => { setAddingRepo(false); setRepoMsg(""); setSelectedRepos(new Set()); }}>{t("project.blocksPage.cancel", "Cancel")}</Button>
            </div>
          </div>
        )}
        {repoMsg && <p className="mt-2 text-[13px] font-medium text-green-600">{repoMsg}</p>}
      </Card>
    </div>
  );
}
