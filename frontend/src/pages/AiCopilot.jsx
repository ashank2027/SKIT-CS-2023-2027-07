import { useState, useEffect, useRef, useMemo } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import api from '../services/api'
import useAuth from '../hooks/useAuth'
import { useGlobalToast } from '../context/ToastContext'
import { mockDashboardData } from '../data/mockData'

// Pre-configured prompt suggestions
const SUGGESTED_PROMPTS = [
  {
    title: 'Highest Emission Category',
    prompt: 'What was our highest emission category in Q3 2026 and what facility caused it?',
    icon: '📊',
    category: 'Ledger Audit',
  },
  {
    title: 'Scope 2 Reduction Plan',
    prompt: 'How can our organization reduce Scope 2 purchased electricity emissions by 15%?',
    icon: '⚡',
    category: 'Decarbonization',
  },
  {
    title: 'Executive Audit Summary',
    prompt: 'Generate an executive summary of our carbon footprint for the upcoming board audit.',
    icon: '📋',
    category: 'Reporting',
  },
  {
    title: 'Transport & Fleet Levers',
    prompt: 'What are the top decarbonization levers for our vehicle fleet?',
    icon: '🚛',
    category: 'Mitigation',
  },
  {
    title: 'CSRD & Scope 3 Guidance',
    prompt: 'What are the mandatory Scope 3 reporting categories required under EU CSRD and ESRS E1?',
    icon: '🌐',
    category: 'Compliance',
  },
]

// Default seed conversations
const DEFAULT_CONVERSATIONS = [
  {
    id: 'conv-1',
    title: 'Q3 2026 Emissions Review',
    updatedAt: '2 hours ago',
    messageCount: 4,
  },
  {
    id: 'conv-2',
    title: 'Renewable Power Transition Plan',
    updatedAt: 'Yesterday',
    messageCount: 6,
  },
  {
    id: 'conv-3',
    title: 'GHG Protocol Scope 3 Guidance',
    updatedAt: '3 days ago',
    messageCount: 2,
  },
]

function buildInitialMessages(userName) {
  const displayName = userName || 'there'
  return [
    {
      id: 'msg-0',
      sender: 'assistant',
      text: `Hello ${displayName}. I am your **EcoInsight AI Copilot**, grounded in your enterprise emission ledger, localized emission factors, and C++ scheduler engine telemetry.\n\nI can help you audit Scope 1, 2, and 3 activities, benchmark historical trajectories, and formulate science-based net-zero reduction roadmaps. What would you like to analyze today?`,
      timestamp: 'Just now',
    },
  ]
}

/**
 * Derive actionable sustainability recommendations from live dashboard/ledger context.
 */
function buildRecommendations(contextData) {
  const d = contextData || mockDashboardData
  const total = Number(d.totalEmissions || 0)
  const topCat = d.highestCategory || { name: 'Electricity', scope: 'Scope 2', value: 0, facility: 'Primary Facility' }
  const topShare = total > 0 ? Math.round((Number(topCat.value || 0) / total) * 100) : 48
  const estScope2Savings = (Number(topCat.value || 0) * 0.22).toFixed(1)
  const scope1Pct = d.ghgAllocation?.scope1 ?? 20
  const scope3Pct = d.ghgAllocation?.scope3 ?? 32

  return [
    {
      id: 'rec-top-source',
      priority: 'High Impact',
      badgeClass: 'badge-success',
      title: `Decarbonize ${topCat.name} (${topShare}% of footprint)`,
      summary: `Primary driver at ${topCat.facility || 'Primary Facility'} (${Number(topCat.value || 0).toLocaleString()} tCO₂e). Switching to a renewable PPA or green tariff can save ~${estScope2Savings} tCO₂e/yr.`,
      prompt: `How can we reduce ${topCat.name} (${topCat.scope || 'Scope 2'}) emissions at ${topCat.facility || 'our main facility'} by 20%?`,
      actionLabel: 'Simulate in Calculator',
      actionPath: '/calculator',
    },
    {
      id: 'rec-scope1',
      priority: `Scope 1 • ${scope1Pct}%`,
      badgeClass: 'badge-warning',
      title: 'Fleet & Heating Fuel Optimization',
      summary: 'Transition diesel fleet routes to HVO100 biofuel or EV vans and enable automated HVAC setbacks to cut direct combustion.',
      prompt: 'Give me a phased 6-month reduction roadmap for our Scope 1 fuel and fleet emissions.',
      actionLabel: 'Review Ledger',
      actionPath: '/emissions',
    },
    {
      id: 'rec-scope3',
      priority: `Scope 3 • ${scope3Pct}%`,
      badgeClass: 'badge-info',
      title: 'Supplier & Value-Chain Coverage',
      summary: 'Consolidate upstream logistics and supplier activity logs via CSV Bulk Import for CSRD ESRS E1 audit readiness.',
      prompt: 'Which Scope 3 categories should we prioritize for CSRD compliance based on our current data?',
      actionLabel: 'Import Supplier CSV',
      actionPath: '/emissions/import',
    },
  ]
}

/**
 * Rich formatted message component that safely parses markdown elements
 * (headers, bold, bullet points, numbered items, code blocks, and GHG badges)
 */
function FormattedMessage({ text, isAssistant }) {
  if (!isAssistant) {
    return <div style={{ whiteSpace: 'pre-wrap' }}>{text}</div>
  }

  const lines = text.split('\n')
  const elements = []
  let inCodeBlock = false
  let codeBlockLines = []
  let codeLang = ''

  lines.forEach((line, idx) => {
    // Code block start/end
    if (line.trim().startsWith('```')) {
      if (inCodeBlock) {
        const codeText = codeBlockLines.join('\n')
        elements.push(
          <div
            key={`code-${idx}`}
            style={{
              background: '#0d1117',
              border: '1px solid var(--border-primary)',
              borderRadius: 'var(--radius-sm)',
              padding: '10px 14px',
              margin: '8px 0',
              fontFamily: 'var(--font-mono)',
              fontSize: 12,
              color: '#58a6ff',
              overflowX: 'auto',
              position: 'relative',
            }}
          >
            {codeLang && (
              <span style={{ position: 'absolute', top: 4, right: 8, fontSize: 10, color: 'var(--text-tertiary)', textTransform: 'uppercase' }}>
                {codeLang}
              </span>
            )}
            <pre style={{ margin: 0 }}>{codeText}</pre>
          </div>
        )
        inCodeBlock = false
        codeBlockLines = []
      } else {
        inCodeBlock = true
        codeLang = line.trim().replace('```', '')
      }
      return
    }

    if (inCodeBlock) {
      codeBlockLines.push(line)
      return
    }

    // Headers (### or ##)
    if (line.startsWith('### ')) {
      elements.push(
        <div key={idx} style={{ fontSize: 14, fontWeight: 700, color: 'var(--accent-primary)', marginTop: 8, marginBottom: 4, display: 'flex', alignItems: 'center', gap: 6 }}>
          <span>🌿</span> {parseInline(line.replace('### ', ''))}
        </div>
      )
      return
    }
    if (line.startsWith('## ')) {
      elements.push(
        <div key={idx} style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-primary)', marginTop: 10, marginBottom: 4 }}>
          {parseInline(line.replace('## ', ''))}
        </div>
      )
      return
    }

    // Bullet points (• or - or *)
    const bulletMatch = line.match(/^(\s*)([•\-*])\s+(.*)/)
    if (bulletMatch) {
      const indentLevel = bulletMatch[1].length > 0 ? 18 : 0
      elements.push(
        <div key={idx} style={{ display: 'flex', gap: 8, marginLeft: indentLevel, margin: '2px 0', alignItems: 'flex-start' }}>
          <span style={{ color: 'var(--accent-primary)', fontSize: 13, lineHeight: '20px' }}>•</span>
          <span style={{ flex: 1, lineHeight: '20px' }}>{parseInline(bulletMatch[3])}</span>
        </div>
      )
      return
    }

    // Numbered lists (1. , 2. )
    const numberedMatch = line.match(/^(\d+)\.\s+(.*)/)
    if (numberedMatch) {
      elements.push(
        <div key={idx} style={{ display: 'flex', gap: 8, margin: '3px 0', alignItems: 'flex-start' }}>
          <span style={{
            background: 'var(--accent-primary-dim)',
            color: 'var(--accent-primary)',
            fontSize: 10,
            fontWeight: 700,
            borderRadius: '50%',
            width: 18,
            height: 18,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
            marginTop: 2,
          }}>
            {numberedMatch[1]}
          </span>
          <span style={{ flex: 1, lineHeight: '20px' }}>{parseInline(numberedMatch[2])}</span>
        </div>
      )
      return
    }

    // Empty line spacer
    if (!line.trim()) {
      elements.push(<div key={idx} style={{ height: 6 }} />)
      return
    }

    // Normal paragraph line
    elements.push(
      <p key={idx} style={{ margin: 0, lineHeight: '20px' }}>
        {parseInline(line)}
      </p>
    )
  })

  return <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>{elements}</div>
}

// Inline parser for bold, code spans, scopes, and badges
function parseInline(text) {
  const parts = text.split(/(\*\*.*?\*\*|`.*?`)/g)
  return parts.map((part, index) => {
    if (part.startsWith('**') && part.endsWith('**')) {
      const content = part.slice(2, -2)
      if (content.includes('Scope 1')) {
        return <strong key={index} style={{ color: '#ff7043', fontWeight: 600 }}>{content}</strong>
      }
      if (content.includes('Scope 2')) {
        return <strong key={index} style={{ color: '#00e5a0', fontWeight: 600 }}>{content}</strong>
      }
      if (content.includes('Scope 3')) {
        return <strong key={index} style={{ color: '#7c4dff', fontWeight: 600 }}>{content}</strong>
      }
      return <strong key={index} style={{ color: 'var(--text-primary)', fontWeight: 600 }}>{content}</strong>
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return (
        <code
          key={index}
          style={{
            background: 'rgba(255,255,255,0.08)',
            padding: '2px 6px',
            borderRadius: 4,
            fontFamily: 'var(--font-mono)',
            fontSize: 11,
            color: 'var(--accent-primary)',
          }}
        >
          {part.slice(1, -1)}
        </code>
      )
    }
    return part
  })
}

export default function AiCopilot() {
  const { user } = useAuth()
  const { showToast } = useGlobalToast()
  const navigate = useNavigate()
  const location = useLocation()

  const [emissionContext, setEmissionContext] = useState(mockDashboardData)
  const [showRecommendations, setShowRecommendations] = useState(true)
  const [conversations, setConversations] = useState(() => {
    try {
      const local = localStorage.getItem('ecoinsight_ai_conversations')
      return local ? JSON.parse(local) : DEFAULT_CONVERSATIONS
    } catch {
      return DEFAULT_CONVERSATIONS
    }
  })
  const [activeConvId, setActiveConvId] = useState(() => {
    return conversations[0]?.id || 'conv-1'
  })
  const [messages, setMessages] = useState(() => {
    try {
      const stored = localStorage.getItem(`ecoinsight_ai_messages_${activeConvId}`)
      return stored ? JSON.parse(stored) : buildInitialMessages(user?.name)
    } catch {
      return buildInitialMessages(user?.name)
    }
  })
  const [inputText, setInputText] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const [errorState, setErrorState] = useState(null)
  const [copiedId, setCopiedId] = useState(null)
  const messagesEndRef = useRef(null)
  const inputRef = useRef(null)
  const consumedPromptRef = useRef(false)

  const recommendations = useMemo(() => buildRecommendations(emissionContext), [emissionContext])

  // Persist conversations list to localStorage
  useEffect(() => {
    try {
      localStorage.setItem('ecoinsight_ai_conversations', JSON.stringify(conversations))
    } catch (e) {
      console.warn('Failed to save conversations to localStorage', e)
    }
  }, [conversations])

  // Persist messages for active conversation
  useEffect(() => {
    try {
      localStorage.setItem(`ecoinsight_ai_messages_${activeConvId}`, JSON.stringify(messages))
    } catch (e) {
      console.warn('Failed to save messages to localStorage', e)
    }
  }, [messages, activeConvId])

  useEffect(() => {
    loadBackendConversations()
    loadLiveEmissionContext()
  }, [])

  // Handle deep-linked prompts sent from Forecast or other pages
  useEffect(() => {
    const incomingPrompt = location.state?.initialPrompt
    if (incomingPrompt && !consumedPromptRef.current) {
      consumedPromptRef.current = true
      navigate(location.pathname, { replace: true, state: null })
      handleSendMessage(incomingPrompt)
    }
  }, [location.state, location.pathname, navigate])

  useEffect(() => {
    scrollToBottom()
  }, [messages, isLoading, errorState])

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }

  const loadLiveEmissionContext = async () => {
    try {
      const dash = await api.getDashboard()
      if (dash && dash.totalEmissions !== undefined) {
        setEmissionContext(dash)
      }
    } catch {
      // Retain mockDashboardData fallback when backend is unavailable
    }
  }

  const loadBackendConversations = async () => {
    try {
      const res = await api.getConversations()
      const list = res?.data || res
      if (Array.isArray(list) && list.length > 0) {
        setConversations(prev => {
          const ids = new Set(prev.map(c => c.id))
          const newFromApi = list.filter(c => !ids.has(c.id))
          return [...newFromApi, ...prev]
        })
      }
    } catch {
      // Offline / mock mode fallback handled gracefully
    }
  }

  const handleSelectConversation = async (convId) => {
    if (convId === activeConvId) return
    setActiveConvId(convId)
    setErrorState(null)
    setIsLoading(true)

    try {
      const localMsgs = localStorage.getItem(`ecoinsight_ai_messages_${convId}`)
      if (localMsgs) {
        setMessages(JSON.parse(localMsgs))
      } else {
        const res = await api.getConversation(convId)
        const remoteMsgs = res?.messages || res?.data?.messages
        if (Array.isArray(remoteMsgs) && remoteMsgs.length > 0) {
          setMessages(remoteMsgs.map((m, idx) => ({
            id: m.id || `msg-${idx}`,
            sender: m.role === 'user' || m.sender === 'user' ? 'user' : 'assistant',
            text: m.content || m.text || '',
            timestamp: m.created_at ? new Date(m.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'Recent',
          })))
        } else {
          setMessages([
            {
              id: `msg-${Date.now()}`,
              sender: 'assistant',
              text: `Loaded session **${conversations.find(c => c.id === convId)?.title || 'Conversation'}**.\n\nAll historical context and ledger queries from this thread are active. How can I assist further?`,
              timestamp: 'Just now',
            },
          ])
        }
      }
    } catch (err) {
      setErrorState({
        message: err.message || 'Unable to fetch conversation history from server.',
        lastQuery: null,
      })
      setMessages([
        {
          id: `msg-${Date.now()}`,
          sender: 'assistant',
          text: `Loaded conversation session **${conversations.find(c => c.id === convId)?.title || 'Conversation'}** from local telemetry.`,
          timestamp: 'Just now',
        },
      ])
    } finally {
      setIsLoading(false)
    }
  }

  const handleNewConversation = () => {
    const newId = `conv-${Date.now()}`
    const newConv = {
      id: newId,
      title: 'New Sustainability Session',
      updatedAt: 'Just now',
      messageCount: 1,
    }
    const welcomeMsg = [
      {
        id: `msg-welcome-${Date.now()}`,
        sender: 'assistant',
        text: `Started a new EcoInsight session for **${user?.organization || 'your organization'}**. Ask questions about your facility emissions (${Number(emissionContext.totalEmissions || 0).toLocaleString()} tCO₂e tracked), emission factors, or ask me to draft a reduction roadmap.`,
        timestamp: 'Just now',
      },
    ]

    setConversations([newConv, ...conversations])
    setActiveConvId(newId)
    setMessages(welcomeMsg)
    setErrorState(null)
    try {
      localStorage.setItem(`ecoinsight_ai_messages_${newId}`, JSON.stringify(welcomeMsg))
    } catch {
      // Ignore storage quota errors
    }
    if (inputRef.current) inputRef.current.focus()
    showToast('New session created', 'success')
  }

  const handleDeleteConversation = (e, convId) => {
    e.stopPropagation()
    if (conversations.length <= 1) {
      showToast('Cannot delete the only remaining session', 'warning')
      return
    }

    const filtered = conversations.filter(c => c.id !== convId)
    setConversations(filtered)
    try {
      localStorage.removeItem(`ecoinsight_ai_messages_${convId}`)
    } catch {
      // Ignore storage errors
    }

    if (activeConvId === convId) {
      const nextActive = filtered[0]?.id || 'conv-1'
      setActiveConvId(nextActive)
      setErrorState(null)
      try {
        const nextMsgs = localStorage.getItem(`ecoinsight_ai_messages_${nextActive}`)
        setMessages(nextMsgs ? JSON.parse(nextMsgs) : buildInitialMessages(user?.name))
      } catch {
        setMessages(buildInitialMessages(user?.name))
      }
    }
    showToast('Session deleted', 'success')
  }

  const handleExportChat = () => {
    const active = conversations.find(c => c.id === activeConvId)
    const title = active?.title || 'EcoInsight_AI_Audit_Chat'
    const auditorName = user?.name || 'Sustainability Lead'
    const markdownLines = [
      `# 🤖 EcoInsight AI Copilot — Session Transcript`,
      `**Organization:** ${user?.organization || 'EcoInsight Enterprise'}`,
      `**Session Title:** ${title}`,
      `**Exported At:** ${new Date().toLocaleString()}`,
      `**Model:** Google Gemini Enterprise Carbon Scope RAG`,
      `---`,
      '',
      ...messages.map(m => {
        const sender = m.sender === 'assistant' ? '🤖 **EcoInsight AI Copilot**' : `👤 **${auditorName}**`
        return `### ${sender} (${m.timestamp})\n\n${m.text}\n\n---`
      }),
    ]

    const blob = new Blob([markdownLines.join('\n')], { type: 'text/markdown;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${title.toLowerCase().replace(/[^a-z0-9]/gi, '_')}_transcript.md`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
    showToast('Transcript exported to markdown (.md)', 'success')
  }

  // Domain-specific intelligent response synthesizer grounded in live emissionContext
  const generateLocalAnswer = (query) => {
    const q = query.toLowerCase()
    const d = emissionContext || mockDashboardData
    const total = Number(d.totalEmissions || 0).toLocaleString('en-US', { minimumFractionDigits: 2 })
    const top = d.highestCategory || { name: 'Purchased Electricity', scope: 'Scope 2', value: 5988, facility: 'Primary Facility' }
    const topVal = Number(top.value || 0).toLocaleString('en-US', { minimumFractionDigits: 2 })
    const topPct = d.totalEmissions > 0 ? ((Number(top.value || 0) / Number(d.totalEmissions)) * 100).toFixed(1) : '48.1'
    const s1 = d.ghgAllocation?.scope1 ?? 20
    const s2 = d.ghgAllocation?.scope2 ?? 48
    const s3 = d.ghgAllocation?.scope3 ?? 32
    const targetDrop = (Number(top.value || 0) * 0.15).toFixed(1)

    if (q.includes('forecast') || q.includes('projection') || q.includes('trajectory') || q.includes('scenario') || q.includes('what-if')) {
      return `### 🔮 Forecast Trajectory & Scenario Action Plan\n\n• **Current Baseline Exposure:** **${total} tCO₂e** tracked, led by **${top.name} (${top.scope || 'Scope 2'})** at **${topVal} tCO₂e**.\n• **Priority Abatement Sequence:**\n  1. **Lock in Renewable Power (PPA / Green Tariff):** Immediate Scope 2 reduction lever — shifting 40–85% of grid electricity delivers the steepest drop in your forward trajectory.\n  2. **Fleet & Thermal Electrification:** Replace high-emission diesel routes with EVs or HVO100 biofuels alongside smart HVAC setbacks.\n  3. **Verify Monthly Variance:** Compare actual ledger entries against the 95% confidence band each month in **Predictive AI & Forecast** to catch demand spikes early.`
    }

    if (q.includes('highest') || q.includes('peak') || q.includes('q3') || q.includes('largest')) {
      return `Based on your emissions ledger for **${user?.organization || 'your organization'}**:\n\n• **Highest Category:** ${top.name} (**${top.scope || 'Scope 2'}**) totaling **${topVal} tCO₂e** (${topPct}% of organizational total of ${total} tCO₂e).\n• **Primary Source:** ${top.facility || 'Primary Facility'}.\n• **Top Breakdown Items:** ${(d.categoryBreakdown || []).slice(0, 3).map(c => `${c.name} (${Number(c.value).toLocaleString()} tCO₂e)`).join(', ')}.\n\n*Recommendation:* Transitioning ${top.facility || 'your primary facility'} to a renewable Power Purchase Agreement (PPA) will deliver the fastest reduction in your overall footprint.`
    }

    if (q.includes('scope 2') || q.includes('reduc') || q.includes('electricity') || q.includes('15%') || q.includes('20%')) {
      return `To achieve a **15% reduction in ${top.name} (${top.scope || 'Scope 2'})** (~**${targetDrop} tCO₂e** saved):\n\n1. **Virtual PPA / Green Tariff:** Procure renewable Energy Attribute Certificates (EACs/Guarantees of Origin) for ${top.facility || 'your main facilities'}.\n2. **HVAC & Server Optimization:** Implement automated off-hours setbacks and variable-speed drives, delivering an estimated 4–6% demand drop.\n3. **On-Site Solar Assessment:** Evaluate rooftop PV arrays to offset baseline grid kWh consumption.\n\nYou can model exact savings in the **Carbon Calculator** or schedule a projection in **Forecast**.`
    }

    if (q.includes('summary') || q.includes('audit') || q.includes('report') || q.includes('board')) {
      return `### 🌿 Executive GHG Accounting Audit Summary\n\n• **Organization:** ${user?.organization || 'EcoInsight Enterprise'}\n• **Total Tracked Emissions:** **${total} tCO₂e**\n• **GHG Protocol Allocation:**\n  - **Scope 1 (Direct):** ${s1}% — Natural gas & Fleet diesel\n  - **Scope 2 (Indirect Energy):** ${s2}% — Purchased grid electricity\n  - **Scope 3 (Value Chain):** ${s3}% — Logistics, supply chain & waste\n• **Highest Exposure:** ${top.name} (${topVal} tCO₂e at ${top.facility || 'Primary Facility'})\n• **Audit Verification Status:** Validated against localized DEFRA/IEA/IPCC emission factors.`
    }

    if (q.includes('fleet') || q.includes('transport') || q.includes('munich') || q.includes('diesel') || q.includes('scope 1') || q.includes('fuel')) {
      return `### 🚛 Scope 1 Fleet & Fuel Decarbonization Assessment\n\n• **Current Scope 1 Share:** **${s1}%** of your **${total} tCO₂e** total footprint.\n• **Recommended Interventions:**\n  1. **Route Optimization:** Telemetry-based route clustering cuts deadhead mileage by ~8.5%.\n  2. **HVO100 Biofuel Transition:** Drop-in renewable diesel reduces well-to-wheel emissions by up to 85% without retrofitting.\n  3. **EV Fleet Phase-In:** Replacing light commercial diesel vans with EVs charged on green tariffs eliminates tailpipe emissions.`
    }

    if (q.includes('csrd') || q.includes('scope 3') || q.includes('esrs') || q.includes('compliance')) {
      return `### 🌐 CSRD ESRS E1 & GHG Protocol Scope 3 Guidance\n\nUnder the **EU Corporate Sustainability Reporting Directive (CSRD)** and **ESRS E1 Climate Standard**, Scope 3 currently represents **${s3}%** of your tracked footprint. Prioritize these categories:\n\n1. **Category 1 (Purchased Goods & Services):** Embedded carbon across hardware and raw materials.\n2. **Category 4 (Upstream Transportation):** Freight, shipping, and intermodal logistics.\n3. **Category 6 (Business Travel):** Commercial aviation and rail journeys.\n4. **Category 5 (Waste Generated in Operations):** Landfill vs recycling diversion.\n\n*Action Point:* Import batch supplier emissions directly via **CSV Bulk Import** (\`/emissions/import\`).`
    }

    return `I analyzed your query against **${user?.organization || 'your organization'}'s** active emissions context.\n\nYou are currently tracking **${total} tCO₂e**, with **${top.name} (${top.scope || 'Scope 2'})** as your largest category (**${topVal} tCO₂e**). All records logged through the Emissions Hub or CSV Bulk Import are mapped to GHG Protocol scopes.\n\nAsk me about facility benchmarks, Scope 1/2/3 reduction scenarios, or board audit summaries.`
  }

  const handleSendMessage = async (textToSend = null, { appendUserMessage = true } = {}) => {
    const query = (textToSend || inputText).trim()
    if (!query || isLoading) return

    setErrorState(null)

    let nextMessages = messages
    if (appendUserMessage) {
      const userMessage = {
        id: `msg-${Date.now()}`,
        sender: 'user',
        text: query,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      }
      nextMessages = [...messages, userMessage]
      setMessages(nextMessages)
      setInputText('')

      setConversations(prev =>
        prev.map(c => {
          if (c.id === activeConvId) {
            return {
              ...c,
              title: messages.length <= 1 ? query.slice(0, 36) + (query.length > 36 ? '…' : '') : c.title,
              updatedAt: 'Just now',
              messageCount: (c.messageCount || 0) + 1,
            }
          }
          return c
        })
      )
    }

    setIsLoading(true)

    try {
      const response = await api.aiChat(query, activeConvId)

      // When backend is offline, api.request returns null -> synthesize locally using live context
      const backendReply =
        response?.reply ||
        response?.data?.reply ||
        response?.message ||
        response?.answer ||
        response?.content

      const assistantText = backendReply || generateLocalAnswer(query)

      // Sync backend-created conversationId if returned
      const returnedConvId = response?.conversationId || response?.data?.conversationId
      if (returnedConvId && returnedConvId !== activeConvId) {
        setConversations(prev =>
          prev.map(c => (c.id === activeConvId ? { ...c, id: returnedConvId } : c))
        )
        setActiveConvId(returnedConvId)
      }

      const assistantMessage = {
        id: `msg-resp-${Date.now()}`,
        sender: 'assistant',
        text: assistantText,
        offlineMode: !backendReply,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      }

      setMessages([...nextMessages, assistantMessage])
    } catch (err) {
      setErrorState({
        message: err.message || 'AI Copilot request failed. Please retry or use local ledger synthesis.',
        lastQuery: query,
      })
      showToast(err.message || 'AI Copilot error', 'error')
    } finally {
      setIsLoading(false)
    }
  }

  const handleUseLocalFallback = () => {
    if (!errorState?.lastQuery) {
      setErrorState(null)
      return
    }
    const assistantMessage = {
      id: `msg-resp-${Date.now()}`,
      sender: 'assistant',
      text: generateLocalAnswer(errorState.lastQuery),
      offlineMode: true,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    }
    setMessages(prev => [...prev, assistantMessage])
    setErrorState(null)
  }

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      handleSendMessage()
    }
  }

  const copyToClipboard = (text, id) => {
    navigator.clipboard.writeText(text)
    setCopiedId(id)
    showToast('Copied to clipboard!', 'success')
    setTimeout(() => setCopiedId(null), 2000)
  }

  const activeConv = conversations.find(c => c.id === activeConvId)

  return (
    <div className="fade-in" style={{ display: 'flex', flexDirection: 'column', minHeight: 'calc(100vh - 120px)' }}>
      {/* Page Header */}
      <div className="page-header" style={{ marginBottom: 'var(--space-md)' }}>
        <div className="page-header-top">
          <div>
            <h1 className="page-title" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              🤖 EcoInsight AI Copilot
              <span className="badge badge-success" style={{ fontSize: 10, letterSpacing: 0.5 }}>
                GEMINI GROUNDED
              </span>
            </h1>
            <p className="page-description">
              Enterprise generative intelligence for GHG Protocol accounting, audit queries, and science-based decarbonization recommendations.
            </p>
          </div>
          <div className="page-header-actions" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setShowRecommendations(prev => !prev)}
            >
              {showRecommendations ? '✨ Hide Recommendations' : '✨ Show Recommendations'}
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={handleExportChat}
              title="Export this chat as Markdown document"
            >
              📥 Export Chat (.md)
            </button>
            <button type="button" className="btn btn-primary btn-sm" onClick={handleNewConversation}>
              + New Session
            </button>
          </div>
        </div>
      </div>

      {/* Data-Backed AI Sustainability Recommendations (Section 3L & Phase 9) */}
      {showRecommendations && (
        <div className="ai-recs-grid" style={{ marginBottom: 'var(--space-md)' }}>
          {recommendations.map((rec) => (
            <div key={rec.id} className="card" style={{ padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <span className={`badge ${rec.badgeClass}`} style={{ fontSize: 10 }}>{rec.priority}</span>
                <button
                  type="button"
                  onClick={() => navigate(rec.actionPath)}
                  style={{
                    background: 'none',
                    border: 'none',
                    color: 'var(--accent-secondary)',
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: 'pointer',
                    padding: 0,
                  }}
                >
                  {rec.actionLabel} ➔
                </button>
              </div>
              <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)' }}>{rec.title}</div>
              <div style={{ fontSize: 11, color: 'var(--text-secondary)', lineHeight: 1.45, flex: 1 }}>
                {rec.summary}
              </div>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={() => handleSendMessage(rec.prompt)}
                disabled={isLoading}
                style={{ alignSelf: 'flex-start', fontSize: 11 }}
              >
                ✨ Analyze in Copilot
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Main Two-Column Layout */}
      <div className="ai-copilot-grid">
        {/* Left Column: Conversation Sidebar */}
        <div className="card" style={{ display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          <div className="card-header" style={{ padding: '12px 16px', borderBottom: '1px solid var(--border-primary)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%' }}>
              <span style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 1, color: 'var(--text-tertiary)' }}>
                Audit Sessions ({conversations.length})
              </span>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={handleNewConversation}
                style={{ fontSize: 11, color: 'var(--accent-primary)', padding: '2px 6px', background: 'none', border: 'none', cursor: 'pointer' }}
                title="Start a new chat session"
              >
                + New
              </button>
            </div>
          </div>

          <div className="card-body" style={{ padding: '8px', overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: 4 }}>
            {conversations.map(conv => {
              const isActive = conv.id === activeConvId
              return (
                <div
                  key={conv.id}
                  onClick={() => handleSelectConversation(conv.id)}
                  style={{
                    padding: '10px 12px',
                    borderRadius: 'var(--radius-sm)',
                    background: isActive ? 'var(--accent-primary-dim)' : 'transparent',
                    border: `1px solid ${isActive ? 'var(--accent-primary)' : 'transparent'}`,
                    cursor: 'pointer',
                    transition: 'all var(--transition-fast)',
                    position: 'relative',
                  }}
                  onMouseEnter={(e) => {
                    if (!isActive) e.currentTarget.style.background = 'var(--bg-card-hover)'
                  }}
                  onMouseLeave={(e) => {
                    if (!isActive) e.currentTarget.style.background = 'transparent'
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div style={{
                      fontSize: 13,
                      fontWeight: isActive ? 600 : 500,
                      color: isActive ? 'var(--text-primary)' : 'var(--text-secondary)',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      maxWidth: '85%',
                    }}>
                      {conv.title}
                    </div>
                    {conversations.length > 1 && (
                      <button
                        type="button"
                        onClick={(e) => handleDeleteConversation(e, conv.id)}
                        title="Delete session"
                        aria-label={`Delete ${conv.title}`}
                        style={{
                          background: 'none',
                          border: 'none',
                          color: 'var(--text-tertiary)',
                          fontSize: 12,
                          cursor: 'pointer',
                          padding: '2px',
                          opacity: 0.6,
                        }}
                        onMouseEnter={(e) => { e.currentTarget.style.opacity = '1'; e.currentTarget.style.color = '#ef4444' }}
                        onMouseLeave={(e) => { e.currentTarget.style.opacity = '0.6'; e.currentTarget.style.color = 'var(--text-tertiary)' }}
                      >
                        ✕
                      </button>
                    )}
                  </div>
                  <div style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    fontSize: 10,
                    color: 'var(--text-tertiary)',
                    marginTop: 4,
                  }}>
                    <span>{conv.updatedAt || 'Recent'}</span>
                    <span>{conv.messageCount || 1} msgs</span>
                  </div>
                </div>
              )
            })}
          </div>

          {/* Model Footprint Badge */}
          <div style={{
            padding: '12px 16px',
            borderTop: '1px solid var(--border-primary)',
            background: 'var(--bg-tertiary)',
            fontSize: 11,
            color: 'var(--text-tertiary)',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
          }}>
            <span style={{ color: 'var(--accent-primary)', fontSize: 16 }}>●</span>
            <div>
              <div style={{ color: 'var(--text-primary)', fontWeight: 600 }}>Gemini Carbon RAG</div>
              <div style={{ fontSize: 10 }}>
                {Number(emissionContext.totalEmissions || 0).toLocaleString()} tCO₂e Ledger Grounded
              </div>
            </div>
          </div>
        </div>

        {/* Right Column: Chat Stream & Input Area */}
        <div className="card" style={{ display: 'flex', flexDirection: 'column', overflow: 'hidden', minHeight: 460 }}>
          {/* Chat Stream Header */}
          <div style={{
            padding: '12px 20px',
            borderBottom: '1px solid var(--border-primary)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            background: 'var(--bg-card)',
            gap: 10,
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
              <div style={{
                width: 32,
                height: 32,
                borderRadius: 'var(--radius-sm)',
                background: 'var(--accent-primary-dim)',
                color: 'var(--accent-primary)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: 16,
                flexShrink: 0,
              }}>
                🤖
              </div>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {activeConv?.title || 'Carbon Intelligence Session'}
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                  Connected to Localized Factors, PostgreSQL Activity Ledger & C++ Scheduler
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexShrink: 0 }}>
              <button
                type="button"
                className="btn btn-sm btn-outline"
                onClick={() => {
                  setMessages(buildInitialMessages(user?.name))
                  setErrorState(null)
                  try {
                    localStorage.setItem(`ecoinsight_ai_messages_${activeConvId}`, JSON.stringify(buildInitialMessages(user?.name)))
                  } catch {
                    // Ignore storage errors
                  }
                  showToast('Session messages reset', 'info')
                }}
                title="Reset messages in current session"
                style={{ fontSize: 11 }}
              >
                Clear Messages
              </button>
            </div>
          </div>

          {/* Messages Arena */}
          <div style={{
            flex: 1,
            overflowY: 'auto',
            padding: '20px',
            display: 'flex',
            flexDirection: 'column',
            gap: 16,
          }}>
            {/* Quick Prompt Chips (show when conversation is fresh) */}
            {messages.length <= 2 && (
              <div style={{ marginBottom: 8 }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-tertiary)', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 10 }}>
                  Suggested Audit Prompts & Analysis
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 8 }}>
                  {SUGGESTED_PROMPTS.map((item, idx) => (
                    <button
                      type="button"
                      key={idx}
                      onClick={() => handleSendMessage(item.prompt)}
                      style={{
                        padding: '10px 14px',
                        background: 'var(--bg-tertiary)',
                        border: '1px solid var(--border-primary)',
                        borderRadius: 'var(--radius-sm)',
                        textAlign: 'left',
                        cursor: 'pointer',
                        transition: 'all var(--transition-fast)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                      }}
                      onMouseEnter={(e) => {
                        e.currentTarget.style.borderColor = 'var(--accent-primary)'
                        e.currentTarget.style.background = 'var(--bg-card-hover)'
                      }}
                      onMouseLeave={(e) => {
                        e.currentTarget.style.borderColor = 'var(--border-primary)'
                        e.currentTarget.style.background = 'var(--bg-tertiary)'
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: 'var(--text-primary)' }}>
                          <span>{item.icon}</span>
                          <span>{item.title}</span>
                        </div>
                        <span className="badge badge-info" style={{ fontSize: 9 }}>{item.category}</span>
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--text-secondary)', lineHeight: 1.4 }}>
                        {item.prompt}
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Rendered Messages */}
            {messages.map((msg) => {
              const isAssistant = msg.sender === 'assistant'
              return (
                <div
                  key={msg.id}
                  style={{
                    display: 'flex',
                    gap: 12,
                    alignSelf: isAssistant ? 'flex-start' : 'flex-end',
                    maxWidth: isAssistant ? '90%' : '75%',
                  }}
                >
                  {isAssistant && (
                    <div style={{
                      width: 32,
                      height: 32,
                      borderRadius: '50%',
                      background: 'var(--accent-primary-dim)',
                      border: '1px solid var(--accent-primary)',
                      color: 'var(--accent-primary)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: 15,
                      flexShrink: 0,
                    }}>
                      🤖
                    </div>
                  )}

                  <div style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: isAssistant ? 'flex-start' : 'flex-end',
                    maxWidth: '100%',
                  }}>
                    <div style={{
                      padding: '12px 18px',
                      borderRadius: isAssistant ? '4px 14px 14px 14px' : '14px 14px 4px 14px',
                      background: isAssistant ? 'var(--bg-tertiary)' : 'linear-gradient(135deg, #00e5a0, #00bcd4)',
                      color: isAssistant ? 'var(--text-primary)' : '#0a0e14',
                      border: isAssistant ? '1px solid var(--border-primary)' : 'none',
                      fontSize: 13,
                      lineHeight: 1.6,
                      boxShadow: 'var(--shadow-sm)',
                    }}>
                      <FormattedMessage text={msg.text} isAssistant={isAssistant} />
                    </div>

                    <div style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      marginTop: 4,
                      fontSize: 10,
                      color: 'var(--text-tertiary)',
                    }}>
                      <span>{msg.timestamp}</span>
                      {isAssistant && (
                        <>
                          <button
                            type="button"
                            onClick={() => copyToClipboard(msg.text, msg.id)}
                            style={{
                              background: 'none',
                              border: 'none',
                              color: copiedId === msg.id ? 'var(--accent-primary)' : 'var(--text-tertiary)',
                              cursor: 'pointer',
                              fontSize: 10,
                              padding: 0,
                            }}
                          >
                            {copiedId === msg.id ? '✓ Copied' : '📋 Copy'}
                          </button>
                          <span>•</span>
                          <span style={{ color: msg.offlineMode ? 'var(--accent-secondary)' : 'var(--accent-primary)', fontSize: 10 }}>
                            {msg.offlineMode ? 'Ledger Grounded (Local)' : 'GHG Verified'}
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  {!isAssistant && (
                    <div style={{
                      width: 32,
                      height: 32,
                      borderRadius: '50%',
                      background: 'var(--bg-elevated)',
                      border: '1px solid var(--border-primary)',
                      color: 'var(--text-primary)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: 14,
                      flexShrink: 0,
                    }}>
                      👤
                    </div>
                  )}
                </div>
              )
            })}

            {/* Loading Shimmer / Thinking Indicator */}
            {isLoading && (
              <div style={{ display: 'flex', gap: 12, alignSelf: 'flex-start', maxWidth: '85%' }}>
                <div style={{
                  width: 32,
                  height: 32,
                  borderRadius: '50%',
                  background: 'var(--accent-primary-dim)',
                  border: '1px solid var(--accent-primary)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: 15,
                }}>
                  🤖
                </div>
                <div style={{
                  padding: '12px 18px',
                  borderRadius: '4px 14px 14px 14px',
                  background: 'var(--bg-tertiary)',
                  border: '1px solid var(--border-primary)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                }}>
                  <div className="loader" style={{ width: 14, height: 14, borderWidth: 2 }}></div>
                  <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    Synthesizing carbon telemetry via Gemini RAG engine...
                  </span>
                </div>
              </div>
            )}

            {/* Explicit Error State Banner (Contract Section 13) */}
            {errorState && !isLoading && (
              <div
                role="alert"
                style={{
                  padding: '12px 16px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--accent-danger-dim)',
                  border: '1px solid rgba(255, 82, 82, 0.35)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ fontSize: 12, color: 'var(--accent-danger)' }}>
                  <strong>⚠ Request Error:</strong> {errorState.message}
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  {errorState.lastQuery && (
                    <>
                      <button
                        type="button"
                        className="btn btn-sm btn-secondary"
                        onClick={() => handleSendMessage(errorState.lastQuery, { appendUserMessage: false })}
                      >
                        ↻ Retry
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-outline"
                        onClick={handleUseLocalFallback}
                      >
                        Use Local Context
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className="btn btn-sm btn-outline"
                    onClick={() => setErrorState(null)}
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            )}

            <div ref={messagesEndRef} />
          </div>

          {/* Input Box Footer */}
          <div style={{
            padding: '14px 20px',
            borderTop: '1px solid var(--border-primary)',
            background: 'var(--bg-secondary)',
          }}>
            <div style={{
              display: 'flex',
              gap: 10,
              alignItems: 'center',
              background: 'var(--bg-input)',
              border: '1px solid var(--border-primary)',
              borderRadius: 'var(--radius-md)',
              padding: '6px 12px',
              transition: 'border-color var(--transition-fast)',
            }}>
              <input
                ref={inputRef}
                type="text"
                className="form-input"
                aria-label="Ask AI Copilot a sustainability question"
                placeholder="Ask about emissions, reduction levers, or GHG Protocol scopes..."
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                onKeyDown={handleKeyDown}
                disabled={isLoading}
                style={{
                  background: 'transparent',
                  border: 'none',
                  padding: '8px 4px',
                  fontSize: 13,
                  boxShadow: 'none',
                }}
              />
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => handleSendMessage()}
                disabled={!inputText.trim() || isLoading}
                style={{
                  padding: '8px 16px',
                  fontSize: 13,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                <span>Send</span>
                <span>➤</span>
              </button>
            </div>
            <div style={{
              fontSize: 10,
              color: 'var(--text-tertiary)',
              marginTop: 6,
              textAlign: 'center',
            }}>
              EcoInsight AI Copilot generates guidance according to GHG Protocol standards. Verify metrics before statutory audit submissions.
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
