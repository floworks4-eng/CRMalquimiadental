import { privateIntake } from '@/server/intake/http'
export async function POST(request: Request) { return privateIntake(request, 'review-resolve') }
