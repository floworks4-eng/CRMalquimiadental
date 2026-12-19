import { publicIntake } from '@/server/intake/http'
export async function POST(request: Request) { return publicIntake(request, 'context') }
