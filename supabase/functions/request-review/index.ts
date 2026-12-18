// supabase/functions/request-review/index.ts
import { serve } from 'https://deno.land/std@0.177.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.7.1'
import { Resend } from 'https://esm.sh/resend@2.0.0'
import { authorizeCron, isDryRunRequest } from '../_shared/cronAuth.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
  'Content-Type': 'application/json'
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  const auth = await authorizeCron(req, 'REQUEST_REVIEW_CRON_SECRET')
  if (!auth.ok) {
    console.error(`[request-review] auth code=${auth.code}`)
    return new Response(
      JSON.stringify({ error: auth.publicError }),
      { status: auth.status, headers: corsHeaders }
    )
  }

  if (await isDryRunRequest(req)) {
    return new Response(
      JSON.stringify({ ok: true, dry_run: true }),
      { headers: corsHeaders }
    )
  }

  try {
    const supabaseClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    )

    const resend = new Resend(Deno.env.get('RESEND_API_KEY'))

    // 1. Obtener citas confirmadas que terminaron recientemente
    // Como no hay end_time, calculamos basado en appointment_date y appointment_time
    const now = new Date()
    const fiveHoursAgo = new Date(now.getTime() - (5 * 60 * 60 * 1000))
    
    // Traemos citas de los últimos 7 días que estén 'confirmed'
    const sevenDaysAgo = new Date(now.getTime() - (7 * 24 * 60 * 60 * 1000))
    const sevenDaysAgoStr = sevenDaysAgo.toISOString().split('T')[0]

    const { data: appointments, error } = await supabaseClient
      .from('appointments')
      .select('id, appointment_date, appointment_time, duration, user_id, lawyer_id, status, name, email')
      .eq('status', 'confirmed')
      .gte('appointment_date', sevenDaysAgoStr)

    if (error) throw error

    // 2. Filtrar las que ya terminaron (hace más de 1 hora) y no tienen token aún
    const appointmentsToRequest = []
    
    for (const appt of appointments) {
       // Construir timestamp de fin: date + time + duration
       const startStr = `${appt.appointment_date}T${appt.appointment_time}`
       const startTime = new Date(startStr)
       const endTime = new Date(startTime.getTime() + (appt.duration || 60) * 60 * 1000)
       
       // Si terminó hace más de 1 hora pero menos de 72 horas
       const oneHourAgo = new Date(now.getTime() - (60 * 60 * 1000))
       const seventyTwoHoursAgo = new Date(now.getTime() - (72 * 60 * 60 * 1000))

       if (endTime < oneHourAgo && endTime > seventyTwoHoursAgo) {
          // Verificar si ya tiene token
          const { data: existingToken } = await supabaseClient
            .from('review_tokens')
            .select('id')
            .eq('appointment_id', appt.id)
            .single()
          
          if (!existingToken) {
            appointmentsToRequest.push(appt)
          }
       }
    }

    // 3. Procesar envíos
    const results = await Promise.allSettled(
      appointmentsToRequest.map(async (appointment) => {
        const reviewToken = crypto.randomUUID()
        const expiresAt = new Date()
        expiresAt.setDate(expiresAt.getDate() + 7)

        const { error: tokenError } = await supabaseClient
          .from('review_tokens')
          .insert({
            appointment_id: appointment.id,
            lawyer_id: appointment.lawyer_id,
            token: reviewToken,
            expires_at: expiresAt.toISOString(),
            used: false
          })

        if (tokenError) throw tokenError

        const { data: lawyerData } = await supabaseClient
          .from('profiles')
          .select('first_name, last_name')
          .eq('id', appointment.lawyer_id)
          .single()

        const { data: clientData } = await supabaseClient
          .from('profiles')
          .select('email, first_name, last_name, display_name')
          .eq('user_id', appointment.user_id)
          .single()

        // Prioridad: 
        // 1. Nombre en la cita (lo que escribieron al agendar)
        // 2. Nombre en el perfil
        // 3. Display name
        const clientFirstName = appointment.name?.split(' ')[0] || 
                                clientData?.first_name || 
                                clientData?.display_name || 
                                'Cliente';

        if (!lawyerData || (!clientData?.email && !appointment.email)) {
          throw new Error(`Información incompleta para cita ${appointment.id}`)
        }

        const clientEmail = clientData?.email || appointment.email;
        const reviewUrl = `https://legalup.cl/review?token=${reviewToken}`
        
        await resend.emails.send({
          from: 'LegalUp <hola@legalup.cl>',
          reply_to: 'hola@legalup.cl',
          to: clientEmail,
          subject: '¿Cómo fue tu experiencia con el abogado?',
          html: `
          <!DOCTYPE html>
            <html>
            <head>
              <meta charset="UTF-8">
              <title>Califica al Abogado</title>
            </head>
              <body style="margin:0;padding:16px;background:#f9fafb;">
                <div style="max-width:580px;margin:0 auto;font-family:Inter,Arial,sans-serif;color:#111827;padding:28px;border:1px solid #e5e7eb;border-radius:12px;background:#ffffff;line-height:1.6;">
                <div style="text-align:center;margin-bottom:28px;">
                  <img src="https://legalup.cl/apple-touch-icon.png" alt="LegalUp" style="height:40px;width:40px;vertical-align:middle;margin-right:10px;border:0;" />
                  <span style="color:#1a202c;font-size:22px;font-weight:800;vertical-align:middle;">LegalUp</span>
                </div>
                <h1 style="color: #101820; margin: 0 0 20px 0; font-size: 22px;">¡Escribe una reseña!</h1>
                <p style="color: #475569; line-height: 1.6; font-size: 16px;">Hola ${clientFirstName},</p>
                <p style="color: #475569; line-height: 1.6;">Esperamos que tu cita con el abogado <strong>${lawyerData.first_name} ${lawyerData.last_name}</strong> haya sido de gran ayuda.</p>
                <p style="color: #475569; line-height: 1.6;">Tu opinión es fundamental para nosotros y para otros usuarios que buscan asesoría legal de calidad.</p>
                <div style="text-align: center; margin: 30px 0;">
                  <a href="${reviewUrl}" style="background-color: #101820; color: white; padding: 12px 25px; text-decoration: none; border-radius: 6px; font-weight: bold;">
                    Dejar mi reseña ahora
                  </a>
                </div>
                <p style="color: #666; font-size: 14px; text-align: center;">Este enlace será válido por 7 días.</p>
                <p style="color: #475569; line-height: 1.6; margin: 0; margin-top: 20px;">¡Saludos! 👋</p>
                <p style="color: #475569; line-height: 1.6; margin: 0; font-weight: 500;">Equipo de LegalUp</p>
                
                <p style="font-size:11px;color:#9ca3af;border-top:1px solid #f3f4f6;padding-top:16px;margin-top:32px;text-align:center;">
                  © 2026 LegalUp — Asesoría legal online en Chile.<br />
                  Todos los derechos reservados.<br />
                  Este es un correo automático, por favor no respondas a este mensaje.
                </p>
              </body>
            </html>
          `
        })

        return { id: appointment.id }
      })
    )

    const successful = results.filter(r => r.status === 'fulfilled').length
    const failed = results.filter(r => r.status === 'rejected').length

    return new Response(
      JSON.stringify({ 
        success: true, 
        processed: appointmentsToRequest.length,
        successful,
        failed
      }),
      { headers: { ...corsHeaders } }
    )

  } catch (error) {
    console.error('Error:', error)
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : String(error) }),
      { status: 500, headers: { ...corsHeaders } }
    )
  }
})