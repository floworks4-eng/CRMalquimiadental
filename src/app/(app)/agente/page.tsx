import { AgentView } from '@/components/agent/agent-view'
import { getAgentPanel } from '@/server/queries/agent'

export const metadata = { title: 'Agente · Alquimia Dental' }

export default async function AgentPage() {
  return <AgentView initial={await getAgentPanel()} />
}
