import { useState, useEffect, useMemo } from 'react';
import {
  Settings,
  FlaskConical, Users, Briefcase, FileText, Shield, X, Check, Loader2, Lock, Key, AlertCircle, Trash2, BarChart2
, Mail
} from 'lucide-react';
import Login from './Login';
import GAGrid from '../components/GAGrid';
import EntityForm from '../components/EntityForm';
import ProfileModal from '../components/ProfileModal';
import TaskBoard from '../components/TaskBoard';
import AppHeader from '../components/AppHeader';
import ModuleTabs from '../components/ModuleTabs';
import MailboxTab from '../components/MailboxTab';
import { API, token, signOut } from '../lib/auth';
import { usePermissions } from '../lib/usePermissions';
import { errorMessage } from '../lib/errors';


type Tab = 'labs' | 'committees' | 'clients' | 'docs' | 'reports' | 'tasks' | 'email';

/**
 * Where each tab's records live. Monthly reports are served by the ops router,
 * gated on the same `ops/reports` feature this page checks; it was `/core/reports`,
 * a route that never existed, so the tab could neither list nor save a report.
 */
const endpointFor = (tab: Tab) => (tab === 'reports' ? `${API}/ops/reports` : `${API}/core/${tab}`);

function Ops() {
  const [isAuthenticated, setIsAuthenticated] = useState(!!token());
  const [tab, setTab] = useState<Tab>('labs');
  const [showProfile, setShowProfile] = useState(false);
  const [showEntityForm, setShowEntityForm] = useState(false);
  const [editingRecord, setEditingRecord] = useState<any>(null);
  const [data, setData] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [employees, setEmployees] = useState<any[]>([]);
  const [committeesList, setCommitteesList] = useState<any[]>([]);
  const [labsList, setLabsList] = useState<any[]>([]);
  const [clientsList, setClientsList] = useState<any[]>([]);
  const [showProvisionCrm, setShowProvisionCrm] = useState(false);
  const [showProvisionPortal, setShowProvisionPortal] = useState(false);
  const [selectedClient, setSelectedClient] = useState<any>(null);
  const [clientPortalStatuses, setClientPortalStatuses] = useState<Record<string, any>>({});
  const [showNestedForm, setShowNestedForm] = useState<string | null>(null);

  // Granular Permissions
  // Grants come from the shared hook, which resolves them from the user's role.
  const { grants: userPermissions, loaded: permsLoaded } = usePermissions();

  const handleLogout = () => {
    signOut();
    setIsAuthenticated(false);
  };

  const user = useMemo(() => JSON.parse(localStorage.getItem('ga_user') || '{}'), []);



  const getPerm = (feature: string) => {
    if (user.isSuperadmin) return { canView: true, canEdit: true, canDelete: true };
    return userPermissions.find(p => p.appName === 'ops' && p.feature === feature) || {
      canView: false, canEdit: false, canDelete: false
    };
  };

  const fetchData = () => {
    if (!permsLoaded) return;
    // TaskBoard and MailboxTab fetch their own data; a generic request here only 404s.
    if (tab === 'tasks' || tab === 'email') { setLoading(false); return; }
    setLoading(true);
    fetch(endpointFor(tab), { headers: { Authorization: `Bearer ${token()}` } })
      .then(r => {
        if (r.status === 401) { handleLogout(); throw new Error('Unauthorized'); }
        return r.json();
      })
      .then(d => { setData(d.data || []); setLoading(false); })
      .catch(() => setLoading(false));
  };

  const fetchRelations = () => {
    fetch(`${API}/core/employees`, { headers: { Authorization: `Bearer ${token()}` } })
      .then(r => r.json()).then(d => setEmployees((d.data || []).filter((e: any) => e.employmentStatus === 'active'))).catch(() => { });
    fetch(`${API}/core/committees`, { headers: { Authorization: `Bearer ${token()}` } })
      .then(r => r.json()).then(d => setCommitteesList(d.data || [])).catch(() => { });
    fetch(`${API}/core/labs`, { headers: { Authorization: `Bearer ${token()}` } })
      .then(r => r.json()).then(d => setLabsList(d.data || [])).catch(() => { });
    fetch(`${API}/core/clients`, { headers: { Authorization: `Bearer ${token()}` } })
      .then(r => r.json()).then(d => setClientsList(d.data || [])).catch(() => { });
  };


  useEffect(() => {
    if (isAuthenticated && permsLoaded) {
      fetchData();
      fetchRelations();
    }
  }, [tab, isAuthenticated, permsLoaded]);

  useEffect(() => {
    if (tab === 'clients' && data.length > 0) {
      data.forEach(client => {
        if (!clientPortalStatuses[client.id]) {
          fetch(`${API}/core/clients/${client.id}/portal-status`, { headers: { Authorization: `Bearer ${token()}` } })
            .then(r => r.json()).then(d => {
              setClientPortalStatuses(prev => ({ ...prev, [client.id]: d.data }));
            }).catch(() => { });
        }
      });
    }
  }, [tab, data]);

  // Tab filtering
  const TABS = useMemo(() => {
    const all = [
      { id: 'labs', label: 'Labs', icon: FlaskConical, feature: 'labs' },
      { id: 'committees', label: 'Committees', icon: Users, feature: 'committees' },
      { id: 'clients', label: 'Clients', icon: Briefcase, feature: 'clients' },
      // `docs`, as APP_FEATURES.ops and GET /api/ops/docs declare it. This said
      // `documents`, which nothing grants, so the tab was superadmin-only by accident.
      { id: 'docs', label: 'Documents', icon: FileText, feature: 'docs' },
      { id: 'reports', label: 'Monthly Reports', icon: BarChart2, feature: 'reports' },
      { id: 'tasks', label: 'Tasks', icon: Settings, feature: 'tasks' },
      { id: 'email', label: 'Email', icon: Mail, feature: 'email' },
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
          <h2 className="text-2xl font-bold tracking-tight">Ops Restricted</h2>
          <p className="text-textSecondary text-sm leading-relaxed">
            Administrative operations access is strictly gated. Please contact HQ to provision your feature permissions.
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
    const url = editingRecord ? `${endpointFor(tab)}/${editingRecord.id}` : endpointFor(tab);

    // Ensure boolean fields are correctly typed
    const cleanData = { ...formData };
    if (tab === 'committees' && typeof cleanData.activeStatus === 'string') {
      cleanData.activeStatus = cleanData.activeStatus === 'true';
    }
    if (tab === 'docs' && typeof cleanData.confidential === 'string') {
      cleanData.confidential = cleanData.confidential === 'true';
    }

    try {
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token()}` },
        body: JSON.stringify(cleanData),
      });
      if (res.status === 401) { handleLogout(); return; }
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `Failed to save ${tab.slice(0, -1)}`);
      }
      setShowEntityForm(false);
      setEditingRecord(null);
      fetchData();
    } catch (err) {
      alert(errorMessage(err, 'An error occurred while saving.'));
      throw err;
    }
  };

  const currentFeature = TABS.find(t => t.id === tab)?.feature || 'labs';
  const p = getPerm(currentFeature);

  return (
    <div className="min-h-screen flex flex-col bg-background font-sans text-textPrimary animate-in fade-in duration-700">
      <AppHeader
        icon={Settings}
        title="OPS"
        subtitle="Global Infrastructure"
        onProfile={() => setShowProfile(true)}
        onLogout={handleLogout}
        app="ops"
        roleFallback="Director"
      />

      <ModuleTabs tabs={TABS} active={tab} onChange={(id) => setTab(id as Tab)} />

      <main className="flex-1 p-4 md:p-8 max-w-7xl mx-auto w-full space-y-6 md:space-y-8 animate-in slide-in-from-bottom-2 duration-500">
{tab !== 'tasks' && tab !== 'email' && (
          <GAGrid
            title={TABS.find(t => t.id === tab)?.label || 'Operations'}
            entityName={tab.slice(0, -1)}
            columns={
              tab === 'labs' ? [
                { key: 'labPhoto', label: 'Photo', type: 'image' },
                { key: 'labName', label: 'Lab Name', type: 'text' },
                { key: 'category', label: 'Category', type: 'badge' },
                { key: 'status', label: 'Status', type: 'status' },
                { key: 'createdAt', label: 'Established', type: 'date' },
              ] : tab === 'committees' ? [
                { key: 'committeeName', label: 'Committee Name', type: 'text' },
                { key: 'type', label: 'Type', type: 'badge' },
                { key: 'opsStatus', label: 'Ops Status', type: 'status' },
                { key: 'activeStatus', label: 'Status', render: (v) => v ? '✅ Active' : '❌ Inactive' },
              ] : tab === 'clients' ? [
                { key: 'clientPhoto', label: 'Logo', type: 'image' },
                { key: 'clientName', label: 'Company Name', type: 'text' },
                { key: 'industry', label: 'Industry', type: 'badge' },
                { key: 'contractStatus', label: 'Contract', type: 'status' },
                {
                  key: 'portalStatus',
                  label: 'Portal Access',
                  render: (_, record) => {
                    const status = clientPortalStatuses[record.id];
                    if (!status) return <span className="text-[10px] text-textSecondary italic animate-pulse">Checking...</span>;
                    if (!status.hasLogin) return <span className="text-[10px] text-danger font-black uppercase tracking-widest">No Access</span>;
                    return (
                      <div className="flex items-center gap-2">
                        <div className={`w-1.5 h-1.5 rounded-full ${status.isActive ? 'bg-success' : 'bg-danger'}`} />
                        <span className={`text-[10px] font-black uppercase tracking-widest ${status.isActive ? 'text-success' : 'text-danger'}`}>
                          {status.isActive ? 'Active' : 'Inactive'}
                        </span>
                      </div>
                    );
                  }
                },
              ] : tab === 'docs' ? [
                { key: 'docTitle', label: 'Document Title', type: 'avatar' as const },
                { key: 'docType', label: 'Type', type: 'badge' as const },
                { key: 'confidential', label: 'Confidential', render: (v: any) => v ? '🔒 Yes' : '🔓 No' },
                { key: 'tags', label: 'Tags' },
                { key: 'attachment', label: 'File', type: 'file' as const },
                { key: 'uploadDate', label: 'Uploaded', type: 'date' as const },
              ] : [
                { key: 'reportName', label: 'Report', type: 'avatar' as const },
                { key: 'reportNo', label: 'Report #', type: 'badge' as const },
                { key: 'period', label: 'Period' },
                { key: 'netProfit', label: 'Net Profit', type: 'currency' as const },
                { key: 'opsFinalApproval', label: 'Approved', render: (v: any) => v ? '✅ Yes' : '⏳ Pending' },
              ]
            }
            data={data}
            loading={loading}
            onAdd={() => { setEditingRecord(null); setShowEntityForm(true); }}
            onEdit={(r) => { setEditingRecord(r); setShowEntityForm(true); }}
            onDelete={async (r) => {
              if (!confirm(`Confirm irreversible deletion of this ${tab.slice(0, -1)} record? This action cannot be undone.`)) return;
              try {
                const res = await fetch(`${endpointFor(tab)}/${r.id}`, {
                  method: 'DELETE',
                  headers: { Authorization: `Bearer ${token()}` }
                });
                if (res.status === 401) { handleLogout(); return; }
                if (!res.ok) {
                  const errData = await res.json().catch(() => ({}));
                  throw new Error(errData.error || `Failed to delete ${tab.slice(0, -1)}`);
                }
                fetchData();
              } catch (err) {
                alert(errorMessage(err, 'An error occurred during deletion.'));
              }
            }}
            rowActions={tab === 'clients' ? [
              {
                label: 'Provision Portal',
                icon: Key,
                onClick: (r) => { setSelectedClient(r); setShowProvisionPortal(true); },
                color: 'text-module hover:bg-module/10'
              }
            ] : tab === 'committees' ? [
              {
                label: 'Deprovision CRM',
                icon: Trash2,
                onClick: async (r) => {
                  if (!confirm(`Are you sure you want to completely deprovision the CRM for ${r.committeeName}? This will delete all tickets, documents, and memberships associated with this committee.`)) return;
                  try {
                    const res = await fetch(`${API}/crm/deprovision/${r.id}`, {
                      method: 'DELETE',
                      headers: { Authorization: `Bearer ${token()}` }
                    });
                    if (res.ok) {
                      alert('CRM Deprovisioned successfully');
                      fetchData();
                    } else {
                      const err = await res.json();
                      alert('Error: ' + (err.error || 'Failed to deprovision'));
                    }
                  } catch (err) {
                    alert('Error: ' + (err as Error).message);
                  }
                },
                color: 'text-danger hover:bg-danger/10'
              }
            ] : []}
            canAdd={p.canEdit}
            canEdit={p.canEdit}
            canDelete={p.canDelete}
          />
        )}

        {tab === 'committees' && (
          <div className="mt-8 space-y-6">
            <div className={`flex items-center justify-between p-8 glass-panel rounded-[2.5rem] bg-gradient-to-br from-module/10 to-transparent border-module/20 transition-all ${!p.canEdit ? 'opacity-50 grayscale pointer-events-none' : ''}`}>
              <div className="flex items-center gap-6">
                <div className="w-16 h-16 rounded-[2rem] bg-module flex items-center justify-center shadow-xl shadow-module/20 border border-white/10">
                  <Shield className="w-8 h-8 text-white" />
                </div>
                <div>
                  <h3 className="text-2xl font-black mb-1 tracking-tight">Provision Committee CRM</h3>
                  <p className="text-textSecondary text-xs font-bold uppercase tracking-widest opacity-60">Operations Privilege Required</p>
                </div>
              </div>
              {p.canEdit && (
                <button onClick={() => setShowProvisionCrm(true)} className="px-10 py-4 bg-module hover:bg-moduleHover text-surface text-[10px] font-black uppercase tracking-[0.2em] rounded-2xl transition-all shadow-xl shadow-module/25 flex items-center gap-2 hover:scale-105">
                  Launch CRM
                </button>
              )}
            </div>
          </div>
        )}

        {tab === 'email' && (
          <MailboxTab
            scope={{ kind: 'app', app: 'ops' }}
            heading="OPS mail"
            description="Mailboxes this department holds. Who can read and send from each is managed in HQ."
          />
        )}
        {tab === 'tasks' && <TaskBoard department="Ops" canEdit={getPerm('tasks').canEdit} />}
      </main>

      {showProvisionCrm && (
        <ProvisionCrmModal
          committees={committeesList} employees={employees}
          onClose={() => setShowProvisionCrm(false)}
          onSubmit={async (data) => {
            const res = await fetch(`${API}/crm/provision`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token()}` },
              body: JSON.stringify(data),
            });
            if (!res.ok) throw new Error('Provisioning failed');
            setShowProvisionCrm(false);
          }}
        />
      )}

      {showProvisionPortal && selectedClient && (
        <ProvisionPortalModal
          client={selectedClient}
          onClose={() => { setShowProvisionPortal(false); setSelectedClient(null); }}
          onSubmit={async (data) => {
            const res = await fetch(`${API}/core/clients/${selectedClient.id}/provision-login`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token()}` },
              body: JSON.stringify(data),
            });
            if (!res.ok) {
              const err = await res.json();
              throw new Error(err.error || 'Provisioning failed');
            }
            setShowProvisionPortal(false);
            setSelectedClient(null);
            // Reset status for this client to trigger re-fetch
            setClientPortalStatuses(prev => {
              const next = { ...prev };
              delete next[selectedClient.id];
              return next;
            });
          }}
        />
      )}

      {showProfile && <ProfileModal onClose={() => setShowProfile(false)} />}

      {showEntityForm && (
        <EntityForm
          title={editingRecord ? `Update ${TABS.find(t => t.id === tab)?.label || tab}` : `New ${TABS.find(t => t.id === tab)?.label || tab}`}
          fields={
            tab === 'labs' ? [
              { key: 'labName', label: 'Lab Name', type: 'text' as const, required: true },
              {
                key: 'category', label: 'Category', type: 'select' as const, options: [
                  { value: 'research', label: 'Research' }, { value: 'development', label: 'Development' },
                  { value: 'innovation', label: 'Innovation' }, { value: 'operations', label: 'Operations' },
                ]
              },
              { key: 'description', label: 'Description', type: 'textarea' as const },
              {
                key: 'status', label: 'Status', type: 'select' as const, options: [
                  { value: 'active', label: 'Active' }, { value: 'paused', label: 'Paused' },
                  { value: 'blocked', label: 'Blocked' }, { value: 'closed', label: 'Closed' },
                ], required: true
              },
              { key: 'opsLeadId', label: 'Ops Lead', type: 'select' as const, options: employees.map(e => ({ value: e.id, label: e.name })) },
              { key: 'labPhoto', label: 'Lab Photo', type: 'file' as const, pathPrefix: 'entity-photos' },
            ] : tab === 'committees' ? [
              { key: 'committeeName', label: 'Committee Name', type: 'text' as const, required: true },
              {
                key: 'type', label: 'Type', type: 'select' as const, options: [
                  { value: 'steering', label: 'Steering' }, { value: 'advisory', label: 'Advisory' },
                  { value: 'technical', label: 'Technical' }, { value: 'finance', label: 'Finance' },
                  { value: 'hr', label: 'HR' }, { value: 'legal', label: 'Legal' },
                ]
              },
              {
                key: 'opsStatus', label: 'Ops Status', type: 'select' as const, options: [
                  { value: 'active', label: 'Active' }, { value: 'pending', label: 'Pending' }, { value: 'closed', label: 'Closed' },
                ], required: true
              },
              { key: 'purpose', label: 'Purpose / Mandate', type: 'textarea' as const },
              { key: 'dateFormed', label: 'Date Formed', type: 'date' as const },
              { key: 'activeStatus', label: 'Is Active', type: 'select' as const, options: [{ value: 'true', label: 'Yes' }, { value: 'false', label: 'No' }], initialValue: 'true' },
              { key: 'labId', label: 'Associated Lab', type: 'select' as const, options: labsList.map(l => ({ value: l.id, label: l.labName })), action: { label: '+ New Lab', onClick: () => setShowNestedForm('lab') } },
              { key: 'clientId', label: 'Associated Client', type: 'select' as const, options: clientsList.map(c => ({ value: c.id, label: c.clientName })), action: { label: '+ New Client', onClick: () => setShowNestedForm('client') } },
            ] : tab === 'clients' ? [
              { key: 'clientName', label: 'Client Name', type: 'text' as const, required: true },
              {
                key: 'industry', label: 'Industry', type: 'select' as const, options: [
                  { value: 'technology', label: 'Technology' }, { value: 'finance', label: 'Finance' },
                  { value: 'healthcare', label: 'Healthcare' }, { value: 'retail', label: 'Retail' },
                  { value: 'manufacturing', label: 'Manufacturing' }, { value: 'other', label: 'Other' },
                ]
              },
              { key: 'primaryContact', label: 'Primary Contact', type: 'text' as const },
              { key: 'contactEmail', label: 'Contact Email', type: 'email' as const },
              { key: 'phone', label: 'Phone', type: 'text' as const },
              { key: 'address', label: 'Address', type: 'textarea' as const },
              { key: 'onboardingDate', label: 'Onboarding Date', type: 'date' as const },
              {
                key: 'contractStatus', label: 'Contract Status', type: 'select' as const, options: [
                  { value: 'active', label: 'Active' }, { value: 'onboarding', label: 'Onboarding' },
                  { value: 'renewal', label: 'Up for Renewal' }, { value: 'expired', label: 'Expired' }, { value: 'terminated', label: 'Terminated' },
                ], required: true
              },
              {
                key: 'slaStatus', label: 'SLA Status', type: 'select' as const, options: [
                  { value: 'green', label: 'Green (On Track)' }, { value: 'amber', label: 'Amber (At Risk)' }, { value: 'red', label: 'Red (Breached)' },
                ]
              },
              { key: 'clientPhoto', label: 'Client Logo/Photo', type: 'file' as const, pathPrefix: 'entity-photos' },
            ] : tab === 'reports' ? [
              { key: 'reportName', label: 'Report Name', type: 'text' as const, required: true },
              { key: 'reportNo', label: 'Report Number', type: 'text' as const },
              { key: 'period', label: 'Period (e.g. Q1 2026)', type: 'text' as const },
              { key: 'periodStart', label: 'Period Start', type: 'date' as const },
              { key: 'periodEnd', label: 'Period End', type: 'date' as const },
              { key: 'totalIncome', label: 'Total Income ($)', type: 'number' as const },
              { key: 'totalExpenses', label: 'Total Expenses ($)', type: 'number' as const },
              { key: 'totalSalary', label: 'Total Salary ($)', type: 'number' as const },
              { key: 'otherCapitalInputs', label: 'Other Capital Inputs ($)', type: 'number' as const },
              { key: 'drawings', label: 'Drawings ($)', type: 'number' as const },
              { key: 'tax', label: 'Tax ($)', type: 'number' as const },
              { key: 'grossProfit', label: 'Gross Profit ($)', type: 'number' as const },
              { key: 'netProfit', label: 'Net Profit ($)', type: 'number' as const },
              { key: 'financeClearance', label: 'Finance Clearance', type: 'select' as const, options: [{ value: 'true', label: 'Cleared' }, { value: 'false', label: 'Pending' }] },
              { key: 'hrClearance', label: 'HR Clearance', type: 'select' as const, options: [{ value: 'true', label: 'Cleared' }, { value: 'false', label: 'Pending' }] },
              { key: 'legalClearance', label: 'Legal Clearance', type: 'select' as const, options: [{ value: 'true', label: 'Cleared' }, { value: 'false', label: 'Pending' }] },
              { key: 'opsClearance', label: 'Ops Clearance', type: 'select' as const, options: [{ value: 'true', label: 'Cleared' }, { value: 'false', label: 'Pending' }] },
              { key: 'opsFinalApproval', label: 'Ops Final Approval', type: 'select' as const, options: [{ value: 'true', label: 'Approved' }, { value: 'false', label: 'Pending' }] },
              { key: 'financeNotes', label: 'Finance Notes', type: 'textarea' as const },
              { key: 'hrNotes', label: 'HR Notes', type: 'textarea' as const },
              { key: 'legalNotes', label: 'Legal Notes', type: 'textarea' as const },
              { key: 'opsNotes', label: 'Ops Notes', type: 'textarea' as const },
              { key: 'reportDoc', label: 'Report Document', type: 'file' as const, pathPrefix: 'ops-docs' },
              { key: 'committeeId', label: 'Associated Committee', type: 'select' as const, options: committeesList.map(c => ({ value: c.id, label: c.committeeName })) },
            ] : tab === 'docs' ? [
              { key: 'docTitle', label: 'Document Title', type: 'text' as const, required: true },
              {
                key: 'docType', label: 'Document Type', type: 'select' as const, options: [
                  { value: 'policy', label: 'Policy' }, { value: 'report', label: 'Report' },
                  { value: 'template', label: 'Template' }, { value: 'contract', label: 'Contract' },
                  { value: 'minutes', label: 'Meeting Minutes' }, { value: 'other', label: 'Other' },
                ]
              },
              { key: 'description', label: 'Description', type: 'textarea' as const },
              { key: 'uploadDate', label: 'Upload Date', type: 'date' as const },
              { key: 'confidential', label: 'Confidential', type: 'select' as const, options: [{ value: 'true', label: 'Yes' }, { value: 'false', label: 'No' }] },
              { key: 'tags', label: 'Tags (comma separated)', type: 'text' as const },
              { key: 'committeeId', label: 'Associated Committee', type: 'select' as const, options: committeesList.map(c => ({ value: c.id, label: c.committeeName })) },
              { key: 'clientId', label: 'Associated Client', type: 'select' as const, options: clientsList.map(c => ({ value: c.id, label: c.clientName })) },
              { key: 'attachment', label: 'Document File', type: 'file' as const, pathPrefix: 'ops-docs' },
            ] : [
              { key: 'title', label: 'Task Title', type: 'text' as const, required: true },
              {
                key: 'priority', label: 'Priority', type: 'select' as const, options: [
                  { value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }, { value: 'urgent', label: 'Urgent' },
                ], required: true
              },
              {
                key: 'status', label: 'Status', type: 'select' as const, options: [
                  { value: 'todo', label: 'To Do' }, { value: 'in_progress', label: 'In Progress' }, { value: 'completed', label: 'Completed' },
                ], required: true
              },
              { key: 'assigneeId', label: 'Assignee', type: 'select' as const, options: employees.map(e => ({ value: e.id, label: e.name })) },
            ]
          }
          initialData={editingRecord}
          onClose={() => { setShowEntityForm(false); setEditingRecord(null); }}
          onSubmit={handleEntitySubmit}
        />
      )}

      {showNestedForm === 'lab' && (
        <EntityForm
          title="New Lab"
          fields={[
            { key: 'labName', label: 'Lab Name', type: 'text' as const, required: true },
            { key: 'category', label: 'Category', type: 'text' as const },
            { key: 'description', label: 'Description', type: 'textarea' as const },
            {
              key: 'status', label: 'Status', type: 'select' as const, options: [
                { value: 'active', label: 'Active' }, { value: 'paused', label: 'Paused' }, { value: 'closed', label: 'Closed' },
              ]
            },
            { key: 'opsLeadId', label: 'Ops Lead', type: 'select' as const, options: employees.map(e => ({ value: e.id, label: e.name })) },
          ]}
          onClose={() => setShowNestedForm(null)}
          onSubmit={async (formData) => {
            const res = await fetch(`${API}/core/labs`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token()}` },
              body: JSON.stringify(formData),
            });
            if (!res.ok) throw new Error('Failed to create lab');
            fetchRelations();
            setShowNestedForm(null);
          }}
        />
      )}

      {showNestedForm === 'client' && (
        <EntityForm
          title="New Client"
          fields={[
            { key: 'clientName', label: 'Client Name', type: 'text' as const, required: true },
            { key: 'industry', label: 'Industry', type: 'text' as const },
            { key: 'primaryContact', label: 'Primary Contact', type: 'text' as const },
            { key: 'contactEmail', label: 'Contact Email', type: 'email' as const },
            { key: 'phone', label: 'Phone', type: 'text' as const },
            {
              key: 'contractStatus', label: 'Contract Status', type: 'select' as const, options: [
                { value: 'active', label: 'Active' }, { value: 'onboarding', label: 'Onboarding' }, { value: 'expired', label: 'Expired' },
              ], required: true
            },
          ]}
          onClose={() => setShowNestedForm(null)}
          onSubmit={async (formData) => {
            const res = await fetch(`${API}/core/clients`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token()}` },
              body: JSON.stringify(formData),
            });
            if (!res.ok) throw new Error('Failed to create client');
            fetchRelations();
            setShowNestedForm(null);
          }}
        />
      )}
    </div>
  );
}

export default Ops;

/* ── Provision CRM Modal ── */
function ProvisionCrmModal({ committees, employees, onClose, onSubmit }: { committees: any[]; employees: any[]; onClose: () => void; onSubmit: (data: any) => Promise<void>; }) {
  const [formData, setFormData] = useState({ committeeId: '', employeeIds: [] as string[] });
  const [loading, setLoading] = useState(false);
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formData.committeeId) return;
    setLoading(true);
    try { await onSubmit(formData); } catch (err) { alert('Error: ' + (err as Error).message); }
    finally { setLoading(false); }
  };
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 scrim animate-in fade-in" onClick={onClose}>
      <div className="sheet bg-surface border border-white/10 rounded-[2.5rem] w-full max-w-xl max-h-[90dvh] overflow-y-auto custom-scrollbar shadow-2xl animate-in zoom-in-95 duration-200" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between p-8 border-b border-white/10 bg-white/5">
          <div><h2 className="text-xl font-black uppercase tracking-tight">Provision CRM Instance</h2><p className="text-[10px] text-textSecondary font-black uppercase tracking-widest mt-1">Operational Lifecycle Management</p></div>
          <button onClick={onClose} className="p-2 hover:bg-white/10 rounded-full transition-colors text-textSecondary"><X className="w-5 h-5" /></button>
        </div>
        <form onSubmit={handleSubmit} className="p-8 space-y-6">
          <div><label className="block text-[10px] font-black text-textSecondary uppercase tracking-widest mb-3">Target Committee</label><select required value={formData.committeeId} onChange={e => setFormData({ ...formData, committeeId: e.target.value })} className="w-full bg-surfaceAlt border border-white/10 rounded-2xl px-6 py-4 text-sm focus:outline-none focus:border-module appearance-none transition-all">{committees.map(c => <option key={c.id} value={c.id}>{c.committeeName}</option>)}</select></div>
          <div><label className="block text-[10px] font-black text-textSecondary uppercase tracking-widest mb-3">Internal Personnel Assignments</label><div className="grid grid-cols-1 gap-2 max-h-40 overflow-y-auto custom-scrollbar pr-2">{employees.map(emp => (<label key={emp.id} className="flex items-center gap-3 p-3 rounded-xl bg-white/5 border border-white/5 hover:border-white/10 transition-all cursor-pointer group"><input type="checkbox" checked={(formData.employeeIds || []).includes(emp.id)} onChange={e => { const ids = e.target.checked ? [...(formData.employeeIds || []), emp.id] : (formData.employeeIds || []).filter(id => id !== emp.id); setFormData({ ...formData, employeeIds: ids }); }} className="w-4 h-4 rounded border-white/10 bg-surfaceAlt text-module focus:ring-0" /><div className="flex-1"><p className="text-xs font-bold group-hover:text-white transition-colors">{emp.name}</p><p className="text-[9px] text-textSecondary uppercase font-black tracking-widest">{emp.department}</p></div></label>))}</div></div>
          <div className="pt-6 border-t border-white/10 flex justify-end gap-4"><button type="button" onClick={onClose} className="px-6 py-3 text-[11px] font-black uppercase tracking-widest text-textSecondary hover:text-white transition-colors">Discard</button><button type="submit" disabled={loading || !formData.committeeId} className="px-10 py-4 bg-module hover:bg-moduleHover text-surface text-[11px] font-black uppercase tracking-widest rounded-2xl transition-all shadow-xl shadow-module/25 flex items-center gap-2 disabled:opacity-50">{loading ? 'Provisioning...' : 'Launch CRM'} <Check className="w-4 h-4" /></button></div>
        </form>
      </div>
    </div>
  );
}

/* ── Provision Portal Modal ── */
function ProvisionPortalModal({ client, onClose, onSubmit }: { client: any; onClose: () => void; onSubmit: (data: any) => Promise<void>; }) {
  const [formData, setFormData] = useState({ email: '', displayName: client.clientName || '', password: '', confirmPassword: '' });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (formData.password !== formData.confirmPassword) {
      setError('Passwords do not match');
      return;
    }
    if (formData.password.length < 6) {
      setError('Password must be at least 6 characters');
      return;
    }
    setError('');
    setLoading(true);
    try {
      await onSubmit({ email: formData.email, displayName: formData.displayName, password: formData.password });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 scrim animate-in fade-in" onClick={onClose}>
      <div className="sheet bg-surface border border-white/10 rounded-[2.5rem] w-full max-w-lg max-h-[90dvh] overflow-y-auto custom-scrollbar shadow-2xl animate-in zoom-in-95 duration-200" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between p-8 border-b border-white/10 bg-white/5">
          <div>
            <h2 className="text-xl font-black uppercase tracking-tight">Provision Portal</h2>
            <p className="text-[10px] text-textSecondary font-black uppercase tracking-widest mt-1">Client Access Management</p>
          </div>
          <button onClick={onClose} className="p-2 hover:bg-white/10 rounded-full transition-colors text-textSecondary"><X className="w-5 h-5" /></button>
        </div>
        <form onSubmit={handleSubmit} className="p-8 space-y-5">
          {error && (
            <div className="flex items-center gap-3 p-4 bg-danger/10 border border-danger/20 rounded-2xl text-danger text-xs font-bold">
              <AlertCircle className="w-4 h-4 flex-shrink-0" /> {error}
            </div>
          )}
          <div>
            <label className="block text-[10px] font-black text-textSecondary uppercase tracking-widest mb-2">Display Name</label>
            <input required value={formData.displayName} onChange={e => setFormData({ ...formData, displayName: e.target.value })}
              className="w-full bg-surfaceAlt border border-white/10 rounded-2xl px-5 py-3.5 text-sm focus:outline-none focus:border-module transition-all" />
          </div>
          <div>
            <label className="block text-[10px] font-black text-textSecondary uppercase tracking-widest mb-2">Login Email</label>
            <input required type="email" value={formData.email} onChange={e => setFormData({ ...formData, email: e.target.value })}
              placeholder="client@company.com"
              className="w-full bg-surfaceAlt border border-white/10 rounded-2xl px-5 py-3.5 text-sm focus:outline-none focus:border-module transition-all" />
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-[10px] font-black text-textSecondary uppercase tracking-widest mb-2">Password</label>
              <input required type="password" value={formData.password} onChange={e => setFormData({ ...formData, password: e.target.value })}
                className="w-full bg-surfaceAlt border border-white/10 rounded-2xl px-5 py-3.5 text-sm focus:outline-none focus:border-module transition-all" />
            </div>
            <div>
              <label className="block text-[10px] font-black text-textSecondary uppercase tracking-widest mb-2">Confirm</label>
              <input required type="password" value={formData.confirmPassword} onChange={e => setFormData({ ...formData, confirmPassword: e.target.value })}
                className="w-full bg-surfaceAlt border border-white/10 rounded-2xl px-5 py-3.5 text-sm focus:outline-none focus:border-module transition-all" />
            </div>
          </div>
          <div className="pt-6 flex justify-end gap-4">
            <button type="button" onClick={onClose} className="px-6 py-3 text-[11px] font-black uppercase tracking-widest text-textSecondary hover:text-white transition-colors">Discard</button>
            <button type="submit" disabled={loading} className="px-10 py-4 bg-module hover:bg-moduleHover text-surface text-[11px] font-black uppercase tracking-widest rounded-2xl transition-all shadow-xl shadow-module/25 flex items-center gap-2 disabled:opacity-50">
              {loading ? 'Provisioning...' : 'Enable Access'}
              {!loading && <Check className="w-4 h-4" />}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
