import { useState, useEffect, useMemo, useCallback } from 'react';
import {
  Target, TrendingUp, Calendar, DollarSign,
  Megaphone, UserPlus, Loader2, Lock, MessageSquare, FileText, Mail, Sparkles
} from 'lucide-react';
import Login from './Login';
import OutreachTracker from '../components/OutreachTracker';
import GAGrid from '../components/GAGrid';
import FunnelView from '../components/FunnelView';
import EntityForm from '../components/EntityForm';
import ProfileModal from '../components/ProfileModal';
import TaskBoard from '../components/TaskBoard';
import AppHeader from '../components/AppHeader';
import ModuleTabs from '../components/ModuleTabs';
import DealPipelineView from '../components/DealPipelineView';
import MailboxTab from '../components/MailboxTab';
import LeadGroupsBar, { type LeadGroup, type GroupSelection } from '../components/LeadGroupsBar';
import EmailerPanel from '../components/EmailerPanel';
import LeadInsight from '../components/LeadInsight';
import LeadImportDialog from '../components/LeadImportDialog';
import { groupFields } from '../lib/leadImport';
import { SPREADSHEET_ACCEPT } from '../lib/spreadsheet';
import { API, token, signOut } from '../lib/auth';
import { usePermissions } from '../lib/usePermissions';




type Tab = 'funnels' | 'campaigns' | 'deals' | 'leads' | 'content' | 'sprints' | 'tasks' | 'outreach' | 'email' | 'emailer';

function Acquisition() {
  const [isAuthenticated, setIsAuthenticated] = useState(!!token());
  const [tab, setTab] = useState<Tab>('campaigns');
  const [showProfile, setShowProfile] = useState(false);
  const [showEntityForm, setShowEntityForm] = useState(false);
  const [editingRecord, setEditingRecord] = useState<any>(null);
  const [data, setData] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [funnels, setFunnels] = useState<any[]>([]);
  const [campaigns, setCampaigns] = useState<any[]>([]);
  const [sprintsList, setSprintsList] = useState<any[]>([]);
  const [showNestedForm, setShowNestedForm] = useState<string | null>(null);
  // Leads are filed in groups (folders); the grid shows one group, or all of them.
  const [leadGroup, setLeadGroup] = useState<GroupSelection>('all');
  const [leadGroups, setLeadGroups] = useState<LeadGroup[]>([]);
  const [groupsRefresh, setGroupsRefresh] = useState(0);
  const onGroupsLoaded = useCallback((g: LeadGroup[]) => setLeadGroups(g), []);
  const [insightFor, setInsightFor] = useState<string | null>(null);
  // The spreadsheet import / new-group dialog.
  const [importing, setImporting] = useState<{ mode: 'new' | 'import'; groupId: string | null; file?: File | null } | null>(null);

  // Maps frontend tab IDs to backend route segments
  const tabToRoute = (t: string) => t === 'leads' ? 'contacts' : t;

  // Granular Permissions
  // Grants come from the shared hook, which resolves them from the user's role.
  const { grants: userPermissions, loaded: permsLoaded } = usePermissions();

  const user = useMemo(() => JSON.parse(localStorage.getItem('ga_user') || '{}'), []);



  const getPerm = (feature: string) => {
    if (user.isSuperadmin) return { canView: true, canEdit: true, canDelete: true };
    return userPermissions.find(p => p.appName === 'acquisition' && p.feature === feature) || {
      canView: false, canEdit: false, canDelete: false
    };
  };

  const fetchRelations = () => {
    const fetchWithAuth = (url: string, setter: any) => {
      fetch(url, { headers: { Authorization: `Bearer ${token()}` } })
        .then(r => r.json()).then(d => setter(d.data || [])).catch(() => { });
    };
    fetchWithAuth(`${API}/acquisition/funnels`, setFunnels);
    fetchWithAuth(`${API}/acquisition/campaigns`, setCampaigns);
    fetchWithAuth(`${API}/acquisition/sprints`, setSprintsList);
  };

  const fetchData = () => {
    if (!permsLoaded) return;
    fetchRelations();
    // MailboxTab fetches its own data; a generic request here only 404s.
    if (tab === 'email' || tab === 'emailer') { setLoading(false); return; }
    setLoading(true);
    const route = tabToRoute(tab);
    const query = tab === 'leads' && leadGroup !== 'all' ? `?group=${encodeURIComponent(leadGroup)}` : '';
    fetch(`${API}/acquisition/${route}${query}`, { headers: { Authorization: `Bearer ${token()}` } })
      .then(r => {
        if (r.status === 401) { handleLogout(); throw new Error('Unauthorized'); }
        return r.json();
      })
      .then(d => {
        const rows = d.data || [];
        // A group's own columns are stored as JSON on the lead; the grid and the form
        // read them flattened as `cf_<key>`, which is also what PATCH accepts.
        if (tab === 'leads') for (const r of rows) {
          if (!r.customFields) continue;
          try { for (const [k, v] of Object.entries(JSON.parse(r.customFields))) r[`cf_${k}`] = v; } catch { /* not JSON: shown as nothing */ }
        }
        setData(rows); setLoading(false);
      })
      .catch(() => setLoading(false));
  };


  useEffect(() => {
    if (isAuthenticated && permsLoaded) {
      fetchData();
    }
  }, [tab, isAuthenticated, permsLoaded, leadGroup]);

  const handleLogout = () => {
    signOut();
    setIsAuthenticated(false);
  };

  // Tab filtering
  const TABS = useMemo(() => {
    const all = [
      { id: 'funnels', label: 'Marketing Funnels', icon: Target, feature: 'funnels' },
      { id: 'deals', label: 'Deals Pipeline', icon: DollarSign, feature: 'funnels' },
      { id: 'campaigns', label: 'Campaigns', icon: Megaphone, feature: 'campaigns' },
      // `feature` was 'leads', which APP_FEATURES does not declare — so getPerm
      // returned all-false and this tab was superadmin-only by accident, the same
      // bug as finance/ledgers. The routes it reads gate on `contacts`.
      //
      // Two similar mismatches are left alone deliberately: the Deals tab gates on
      // `funnels` while /deal-* routes gate on `deals`, and Outreach gates on
      // `campaigns` while /outreach gates on `outreach`. Those at least WORK —
      // migration 0024 granted all four from campaigns — so changing them would
      // move access around for no fix, which belongs in its own change.
      { id: 'leads', label: 'Leads & Contacts', icon: UserPlus, feature: 'contacts' },
      { id: 'content', label: 'Documents', icon: FileText, feature: 'content' },
      { id: 'sprints', label: 'Sprints', icon: TrendingUp, feature: 'sprints' },
      { id: 'tasks', label: 'Tasks', icon: Calendar, feature: 'tasks' },
      { id: 'outreach', label: 'Outreach Tracker', icon: MessageSquare, feature: 'campaigns' },
      { id: 'email', label: 'Email', icon: Mail, feature: 'email' },
      // Granted to nobody by default (migration 0058): reaching the AI emailer is a decision made in HQ.
      { id: 'emailer', label: 'AI Emailer', icon: Sparkles, feature: 'emailer' },
    ] as const;

    if (user.isSuperadmin) return all;
    return all.filter(t => getPerm(t.feature).canView);
  }, [userPermissions, user.isSuperadmin]);

  useEffect(() => {
    if (permsLoaded && TABS.length > 0 && !TABS.find(t => t.id === tab)) {
      setTab(TABS[0].id);
    }
  }, [TABS, permsLoaded]);

  if (!isAuthenticated) return <Login onLogin={() => setIsAuthenticated(true)} />;
  if (!permsLoaded) return <div className="min-h-screen bg-background flex items-center justify-center"><Loader2 className="w-12 h-12 text-module animate-spin" /></div>;

  if (TABS.length === 0) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center p-8">
        <div className="glass-panel p-12 rounded-[2.5rem] text-center space-y-6 max-w-md border border-white/10 shadow-2xl">
          <div className="w-20 h-20 bg-module/10 rounded-full flex items-center justify-center mx-auto border border-module/20">
            <Lock className="w-10 h-10 text-module" />
          </div>
          <h2 className="text-2xl font-bold tracking-tight">Acquisition Restricted</h2>
          <p className="text-textSecondary text-sm leading-relaxed">
            Market expansion and lead generation data is strictly provisioned.
            Contact HQ to authorize your granular feature-level access.
          </p>
          <button onClick={() => window.location.href = '/'} className="px-8 py-3 bg-white/5 hover:bg-white/10 rounded-full font-bold text-sm transition-all border border-white/10">
            Return Home
          </button>
        </div>
      </div>
    );
  }

  const handleEntitySubmit = async (formData: any) => {
    const method = editingRecord ? 'PATCH' : 'POST';
    const route = tabToRoute(tab);
    const url = editingRecord
      ? `${API}/acquisition/${route}/${editingRecord.id}`
      : `${API}/acquisition/${route}`;
    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token()}` },
      body: JSON.stringify(formData),
    });
    if (res.status === 401) { handleLogout(); return; }
    // The server's message where it gave one — "that email is already a lead" is
    // something the person can act on; "Failed to save" is not.
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `Failed to save ${tab}`);
    }
    setShowEntityForm(false);
    setEditingRecord(null);
    fetchData();
    if (tab === 'leads') setGroupsRefresh((n) => n + 1);
  };

  // The grid's import button reads CSV, Excel, OpenDocument and Numbers files through
  // the import dialog, into the group being looked at (or a new one).
  const handleImport = (file: File) => {
    const open = leadGroup !== 'all' && leadGroup !== 'unsorted' && leadGroup !== 'lgrp_website';
    setImporting({ mode: 'import', groupId: open ? leadGroup : null, file });
  };

  const openGroup = leadGroups.find((g) => g.id === leadGroup) ?? null;
  const openGroupFields = groupFields(openGroup);

  const currentFeature = TABS.find(t => t.id === tab)?.feature || 'campaigns';
  const p = getPerm(currentFeature);

  return (
    <div className="min-h-screen flex flex-col bg-background font-sans text-textPrimary animate-in fade-in duration-700">
      <AppHeader
        icon={Target}
        title="ACQUISITION"
        subtitle="Growth & Acquisition"
        onProfile={() => setShowProfile(true)}
        onLogout={handleLogout}
        app="acquisition"
        roleFallback="Manager"
      />

      <ModuleTabs tabs={TABS} active={tab} onChange={(id) => setTab(id as Tab)} />

      <main className="flex-1 p-4 md:p-8 max-w-7xl mx-auto w-full space-y-6 md:space-y-8 animate-in slide-in-from-bottom-2 duration-500">
{tab === 'funnels' && (
          <FunnelView
            funnels={funnels}
            canEdit={getPerm('funnels').canEdit}
            canDelete={getPerm('funnels').canDelete}
            onAdd={() => { setEditingRecord(null); setShowEntityForm(true); }}
            onEdit={(f) => { setEditingRecord(f); setShowEntityForm(true); }}
            onDelete={async (f) => {
              if (!confirm(`Irreversible deletion of funnel. Confirm?`)) return;
              await fetch(`${API}/acquisition/funnels/${f.id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token()}` } });
              fetchData();
            }}
          />
        )}
        {tab === 'outreach' && <OutreachTracker />}
        {tab === 'email' && (
          <MailboxTab
            scope={{ kind: 'app', app: 'acquisition' }}
            heading="Acquisition mail"
            description="Mailboxes this department holds. Who can read and send from each is managed in HQ."
          />
        )}
        {tab === 'deals' && (
          <DealPipelineView
            canEdit={getPerm('funnels').canEdit}
            canDelete={getPerm('funnels').canDelete}
          />
        )}
        {tab === 'leads' && getPerm('lead_groups').canView && (
          <LeadGroupsBar
            selected={leadGroup}
            onSelect={setLeadGroup}
            onGroupsLoaded={onGroupsLoaded}
            canEdit={getPerm('lead_groups').canEdit}
            canDelete={getPerm('lead_groups').canDelete}
            refreshKey={groupsRefresh}
            onNewGroup={() => setImporting({ mode: 'new', groupId: null })}
            onImport={(id) => setImporting({ mode: 'import', groupId: id })}
          />
        )}
        {tab === 'emailer' && (
          <EmailerPanel
            canEdit={getPerm('emailer').canEdit}
            canConfigView={getPerm('emailer_config').canView}
            canConfig={getPerm('emailer_config').canEdit}
          />
        )}
        {tab !== 'tasks' && tab !== 'funnels' && tab !== 'deals' && tab !== 'outreach' && tab !== 'email' && tab !== 'emailer' && (
          <GAGrid
            key={tab === 'leads' ? `leads-${leadGroup}` : tab}
            title={TABS.find(t => t.id === tab)?.label || 'Acquisition'}
            entityName={tab === 'leads' ? 'contact' : tab === 'content' ? 'document' : tab.slice(0, -1)}
            columns={
              tab === 'campaigns' ? [
                { key: 'campaignName', label: 'Campaign', type: 'avatar' as const },
                { key: 'type', label: 'Type', type: 'badge' as const },
                { key: 'objective', label: 'Objective' },
                { key: 'budget', label: 'Budget', type: 'currency' as const },
                { key: 'leadsGenerated', label: 'Leads' },
                { key: 'roi', label: 'ROI', render: (v: any) => v ? `${v}%` : '—' },
                { key: 'status', label: 'Status', type: 'status' as const },
                { key: 'startDate', label: 'Start', type: 'date' as const },
                { key: 'endDate', label: 'End', type: 'date' as const },
              ] : tab === 'leads' ? [
                { key: 'fullName', label: 'Name', type: 'avatar' as const },
                { key: 'companyName', label: 'Company' },
                { key: 'email', label: 'Email' },
                { key: 'phone', label: 'Phone' },
                { key: 'whatsapp', label: 'WhatsApp' },
                { key: 'city', label: 'City' },
                // The open group's own columns, from the files imported into it.
                ...openGroupFields.map((f) => ({ key: `cf_${f.key}`, label: f.label })),
                ...(leadGroup === 'all' ? [{
                  key: 'groupId', label: 'Group', type: 'badge' as const,
                  render: (v: unknown) => leadGroups.find((g) => g.id === (v ?? 'unsorted'))?.name ?? 'Unsorted',
                }] : []),
                { key: 'outreachStatus', label: 'Outreach', type: 'status' as const, render: (v: unknown) => String(v ?? 'new').replace(/_/g, ' ') },
                { key: 'emailStatus', label: 'Email check', type: 'badge' as const },
                { key: 'leadSource', label: 'Source', type: 'badge' as const },
                { key: 'pipelineStage', label: 'Pipeline Stage', type: 'status' as const },
                { key: 'contactOwner', label: 'Owner' },
                { key: 'leadScore', label: 'Lead Score' },
              ] : tab === 'content' ? [
                { key: 'contentTitle', label: 'Document Name', type: 'text' as const },
                { key: 'owner', label: 'File', type: 'file' as const },
                { key: 'channel', label: 'Category', type: 'badge' as const },
                { key: 'status', label: 'Status', type: 'status' as const },
                { key: 'publishDate', label: 'Upload Date', type: 'date' as const },
              ] : tab === 'sprints' ? [
                { key: 'sprintName', label: 'Sprint', type: 'avatar' as const },
                { key: 'status', label: 'Status', type: 'status' as const },
                { key: 'startDate', label: 'Start', type: 'date' as const },
                { key: 'endDate', label: 'End', type: 'date' as const },
              ] : [
                { key: 'modelName', label: 'Model' },
                { key: 'status', label: 'Status', type: 'status' as const },
              ]
            }
            data={data}
            loading={loading}
            onAdd={() => { setEditingRecord(null); setShowEntityForm(true); }}
            onEdit={(r) => { setEditingRecord(r); setShowEntityForm(true); }}
            onImport={tab === 'leads' && getPerm('lead_groups').canEdit ? handleImport : undefined}
            importAccept={SPREADSHEET_ACCEPT}
            rowActions={tab === 'leads' && getPerm('emailer').canView ? [{ label: 'Why this score', icon: Sparkles, onClick: (r) => setInsightFor(r.id) }] : []}
            onDelete={async (r) => {
              if (!confirm(`Irreversible deletion of growth record. Confirm?`)) return;
              await fetch(`${API}/acquisition/${tabToRoute(tab)}/${r.id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token()}` } });
              fetchData();
              if (tab === 'leads') setGroupsRefresh((n) => n + 1);
            }}
            canAdd={p.canEdit}
            canEdit={p.canEdit}
            canDelete={p.canDelete}
          />
        )}
        {tab === 'tasks' && <TaskBoard department="Acquisition" canEdit={getPerm('tasks').canEdit} />}
      </main>

      {showProfile && <ProfileModal onClose={() => setShowProfile(false)} />}
      {insightFor && <LeadInsight contactId={insightFor} onClose={() => setInsightFor(null)} />}
      {importing && (
        <LeadImportDialog
          groups={leadGroups}
          mode={importing.mode}
          initialGroupId={importing.groupId}
          initialFile={importing.file}
          onClose={() => { setImporting(null); setGroupsRefresh((n) => n + 1); fetchData(); }}
          onDone={(id) => { setImporting(null); setGroupsRefresh((n) => n + 1); setLeadGroup(id); if (leadGroup === id) fetchData(); }}
        />
      )}

      {showEntityForm && (
        <EntityForm
          title={editingRecord ? `Update Record` : `New Record`}
          fields={
            tab === 'funnels' ? [
              { key: 'funnelName', label: 'Funnel Name', type: 'text' as const, required: true },
              { key: 'campaignId', label: 'Linked Campaign', type: 'select' as const, options: campaigns.map(c => ({ value: c.id, label: c.campaignName })), action: { label: '+ New Campaign', onClick: () => setShowNestedForm('campaign') } },
              { key: 'conversionRatePct', label: 'Conversion Rate (%)', type: 'number' as const },
              { key: 'leadEntryCount', label: 'Lead Entry Count', type: 'number' as const },
              { key: 'conversions', label: 'Total Conversions', type: 'number' as const },
              { key: 'stages', label: 'Stages (JSON)', type: 'textarea' as const },
            ] : tab === 'campaigns' ? [
              { key: 'campaignName', label: 'Campaign Name', type: 'text' as const, required: true },
              {
                key: 'type', label: 'Campaign Type', type: 'select' as const, options: [
                  { value: 'email', label: 'Email' }, { value: 'social', label: 'Social Media' },
                  { value: 'paid_ads', label: 'Paid Ads' }, { value: 'seo', label: 'SEO' },
                  { value: 'event', label: 'Event' }, { value: 'content', label: 'Content' },
                ]
              },
              { key: 'objective', label: 'Campaign Objective', type: 'text' as const },
              { key: 'budget', label: 'Budget ($)', type: 'number' as const },
              { key: 'startDate', label: 'Start Date', type: 'date' as const },
              { key: 'endDate', label: 'End Date', type: 'date' as const },
              { key: 'leadsGenerated', label: 'Leads Generated', type: 'number' as const },
              { key: 'roi', label: 'ROI (%)', type: 'number' as const },
              {
                key: 'status', label: 'Status', type: 'select' as const, options: [
                  { value: 'planning', label: 'Planning' }, { value: 'active', label: 'Active' },
                  { value: 'paused', label: 'Paused' }, { value: 'completed', label: 'Completed' }, { value: 'cancelled', label: 'Cancelled' },
                ]
              },
            ] : tab === 'leads' ? [
              { key: 'fullName', label: 'Full Name', type: 'text' as const, required: true },
              { key: 'companyName', label: 'Company Name', type: 'text' as const },
              { key: 'email', label: 'Email Address', type: 'email' as const },
              { key: 'phone', label: 'Phone Number', type: 'text' as const },
              {
                key: 'leadSource', label: 'Lead Source', type: 'select' as const, options: [
                  { value: 'website', label: 'Website' }, { value: 'referral', label: 'Referral' },
                  { value: 'social', label: 'Social Media' }, { value: 'cold_outreach', label: 'Cold Outreach' },
                  { value: 'event', label: 'Event' }, { value: 'ad', label: 'Advertisement' },
                ]
              },
              {
                key: 'pipelineStage', label: 'Pipeline Stage', type: 'select' as const, options: [
                  { value: 'new', label: 'New' }, { value: 'contacted', label: 'Contacted' },
                  { value: 'qualified', label: 'Qualified' }, { value: 'proposal', label: 'Proposal Sent' },
                  { value: 'negotiation', label: 'Negotiation' }, { value: 'won', label: 'Won' }, { value: 'lost', label: 'Lost' }, { value: 'referred', label: 'Referred' },
                ]
              },
              { key: 'contactOwner', label: 'Contact Owner', type: 'text' as const },
              { key: 'leadScore', label: 'Lead Score (0–100)', type: 'number' as const },
              {
                key: 'groupId', label: 'Group', type: 'select' as const,
                options: [
                  ...leadGroups.filter((g) => g.id !== 'unsorted').map((g) => ({ value: g.id, label: g.name })),
                  { value: 'unsorted', label: 'Unsorted' },
                ],
              },
              { key: 'firstName', label: 'First Name', type: 'text' as const },
              { key: 'lastName', label: 'Last Name', type: 'text' as const },
              { key: 'jobTitle', label: 'Job Title', type: 'text' as const },
              { key: 'whatsapp', label: 'WhatsApp (with country code)', type: 'text' as const },
              { key: 'phoneSecondary', label: 'Second Phone', type: 'text' as const },
              { key: 'website', label: 'Website', type: 'text' as const },
              { key: 'linkedinUrl', label: 'LinkedIn', type: 'text' as const },
              { key: 'industry', label: 'Industry', type: 'text' as const },
              { key: 'companySize', label: 'Company Size', type: 'text' as const },
              { key: 'address', label: 'Address', type: 'text' as const },
              { key: 'city', label: 'City', type: 'text' as const },
              { key: 'country', label: 'Country', type: 'text' as const },
              {
                key: 'outreachStatus', label: 'Outreach Status', type: 'select' as const, options: [
                  { value: 'new', label: 'New' }, { value: 'queued', label: 'Queued' },
                  { value: 'contacted', label: 'Contacted' }, { value: 'follow_up_1', label: 'Follow-up 1 sent' },
                  { value: 'follow_up_2', label: 'Follow-up 2 sent' }, { value: 'follow_up_3', label: 'Follow-up 3 sent' },
                  { value: 'follow_up_4', label: 'Follow-up 4 sent' }, { value: 'replied', label: 'Replied' },
                  { value: 'interested', label: 'Interested' }, { value: 'not_interested', label: 'Not interested' },
                  { value: 'bounced', label: 'Bounced' }, { value: 'unsubscribed', label: 'Unsubscribed' },
                  { value: 'do_not_contact', label: 'Do not contact' }, { value: 'completed', label: 'Sequence completed' },
                ]
              },
              { key: 'notes', label: 'Notes', type: 'textarea' as const },
              // The lead's group's own fields (the group it is in, or the one open for a new lead).
              ...groupFields(leadGroups.find((g) => g.id === (editingRecord ? editingRecord.groupId : leadGroup)))
                .map((f) => ({ key: `cf_${f.key}`, label: f.label, type: (f.type === 'number' ? 'number' : f.type === 'email' ? 'email' : 'text') as 'text' })),
            ] : tab === 'content' ? [
              { key: 'contentTitle', label: 'Document Name', type: 'text' as const, required: true },
              { key: 'owner', label: 'Upload Document', type: 'file' as const, pathPrefix: 'acquisition-docs' },
              {
                key: 'channel', label: 'Category', type: 'select' as const, options: [
                  { value: 'guide', label: 'Guide' }, { value: 'template', label: 'Template' },
                  { value: 'report', label: 'Report' }, { value: 'policy', label: 'Policy' },
                  { value: 'other', label: 'Other' },
                ]
              },
              { key: 'publishDate', label: 'Upload Date', type: 'date' as const },
              {
                key: 'status', label: 'Status', type: 'select' as const, options: [
                  { value: 'draft', label: 'Draft' }, { value: 'review', label: 'In Review' },
                  { value: 'published', label: 'Published' }, { value: 'archived', label: 'Archived' },
                ]
              },
              { key: 'campaignId', label: 'Linked Campaign', type: 'select' as const, options: campaigns.map(c => ({ value: c.id, label: c.campaignName })), action: { label: '+ New Campaign', onClick: () => setShowNestedForm('campaign') } },
            ] : tab === 'sprints' ? [
              { key: 'sprintName', label: 'Sprint Name', type: 'text' as const, required: true },
              { key: 'startDate', label: 'Start Date', type: 'date' as const },
              { key: 'endDate', label: 'End Date', type: 'date' as const },
              { key: 'sprintGoals', label: 'Sprint Goals', type: 'textarea' as const },
              {
                key: 'status', label: 'Status', type: 'select' as const, options: [
                  { value: 'planning', label: 'Planning' }, { value: 'active', label: 'Active' },
                  { value: 'completed', label: 'Completed' }, { value: 'cancelled', label: 'Cancelled' },
                ]
              },
            ] : [
              { key: 'taskName', label: 'Task Name', type: 'text' as const, required: true },
              { key: 'description', label: 'Description', type: 'textarea' as const },
              {
                key: 'priority', label: 'Priority', type: 'select' as const, options: [
                  { value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }, { value: 'urgent', label: 'Urgent' },
                ]
              },
              {
                key: 'status', label: 'Status', type: 'select' as const, options: [
                  { value: 'todo', label: 'To Do' }, { value: 'in_progress', label: 'In Progress' }, { value: 'done', label: 'Done' },
                ]
              },
              { key: 'assignee', label: 'Assignee', type: 'text' as const },
              { key: 'dueDate', label: 'Due Date', type: 'date' as const },
              { key: 'actualEffort', label: 'Actual Effort (hrs)', type: 'number' as const },
              { key: 'sprintId', label: 'Sprint', type: 'select' as const, options: sprintsList.map(s => ({ value: s.id, label: s.sprintName })), action: { label: '+ New Sprint', onClick: () => setShowNestedForm('sprint') } },
              { key: 'campaignId', label: 'Campaign', type: 'select' as const, options: campaigns.map(c => ({ value: c.id, label: c.campaignName })), action: { label: '+ New Campaign', onClick: () => setShowNestedForm('campaign') } },
            ]
          }
          initialData={
            // A new lead starts in the group being looked at.
            editingRecord ?? (tab === 'leads' && leadGroup !== 'all' ? { groupId: leadGroup } : null)
          }
          onClose={() => { setShowEntityForm(false); setEditingRecord(null); }}
          onSubmit={handleEntitySubmit}
        />
      )}

      {showNestedForm === 'campaign' && (
        <EntityForm
          title="New Campaign"
          fields={[
            { key: 'campaignName', label: 'Campaign Name', type: 'text' as const, required: true },
            {
              key: 'type', label: 'Campaign Type', type: 'select' as const, options: [
                { value: 'email', label: 'Email' }, { value: 'social', label: 'Social Media' },
                { value: 'paid_ads', label: 'Paid Ads' }, { value: 'seo', label: 'SEO' },
                { value: 'event', label: 'Event' }, { value: 'content', label: 'Content' },
              ]
            },
            { key: 'objective', label: 'Campaign Objective', type: 'text' as const },
            { key: 'budget', label: 'Budget ($)', type: 'number' as const },
            {
              key: 'status', label: 'Status', type: 'select' as const, options: [
                { value: 'planning', label: 'Planning' }, { value: 'active', label: 'Active' },
              ]
            },
          ]}
          onClose={() => setShowNestedForm(null)}
          onSubmit={async (formData) => {
            const res = await fetch(`${API}/acquisition/campaigns`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token()}` },
              body: JSON.stringify(formData),
            });
            if (!res.ok) throw new Error('Failed to create campaign');
            fetchRelations();
            setShowNestedForm(null);
          }}
        />
      )}

      {showNestedForm === 'sprint' && (
        <EntityForm
          title="New Sprint"
          fields={[
            { key: 'sprintName', label: 'Sprint Name', type: 'text' as const, required: true },
            { key: 'startDate', label: 'Start Date', type: 'date' as const },
            { key: 'endDate', label: 'End Date', type: 'date' as const },
            { key: 'sprintGoals', label: 'Sprint Goals', type: 'textarea' as const },
          ]}
          onClose={() => setShowNestedForm(null)}
          onSubmit={async (formData) => {
            const res = await fetch(`${API}/acquisition/sprints`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token()}` },
              body: JSON.stringify(formData),
            });
            if (!res.ok) throw new Error('Failed to create sprint');
            fetchRelations();
            setShowNestedForm(null);
          }}
        />
      )}
    </div>
  );
}

export default Acquisition;
