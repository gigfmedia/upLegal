import { serve } from 'https://deno.land/std@0.177.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.7.1'
import { Resend } from 'https://esm.sh/resend@2.0.0'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Content-Type': 'application/json'
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    const body = await req.json()
    const { email, lawyerName, lawyerId, appointmentId: requestedAppointmentId } = body || {}
    const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : ''
    const normalizedLawyerId = typeof lawyerId === 'string' ? lawyerId.trim() : ''
    const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

    if (!normalizedEmail || !normalizedLawyerId || !uuidPattern.test(normalizedLawyerId)) {
      throw Object.assign(new Error('Email y lawyerId válido son requeridos'), { status: 400 })
    }
    if (requestedAppointmentId && !uuidPattern.test(String(requestedAppointmentId).trim())) {
      throw Object.assign(new Error('appointmentId inválido'), { status: 400 })
    }

    const authorization = req.headers.get('authorization') || ''
    const bearerMatch = /^Bearer ([^\s]+)$/i.exec(authorization.trim())
    if (!bearerMatch) {
      return new Response(
        JSON.stringify({ error: 'Token Bearer requerido' }),
        { status: 401, headers: { ...corsHeaders } }
      )
    }

    const supabaseClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    )

    const { data: authData, error: authError } = await supabaseClient.auth.getUser(bearerMatch[1])
    const authUser = authData?.user
    if (authError || !authUser?.id) {
      return new Response(
        JSON.stringify({ error: 'Token inválido o expirado' }),
        { status: 401, headers: { ...corsHeaders } }
      )
    }

    const { data: lawyerData, error: lawyerError } = await supabaseClient
      .from('profiles')
      .select('id, user_id, first_name, last_name, display_name')
      .or(`id.eq.${normalizedLawyerId},user_id.eq.${normalizedLawyerId}`)
      .maybeSingle()

    if (lawyerError) throw lawyerError
    if (!lawyerData?.id) {
      throw Object.assign(new Error('No se encontró información del abogado'), { status: 404 })
    }

    const resolvedLawyerName = String(lawyerName || '').trim() ||
      [lawyerData.first_name, lawyerData.last_name].filter(Boolean).join(' ').trim() ||
      String(lawyerData.display_name || '').trim()
    if (!resolvedLawyerName) {
      throw Object.assign(new Error('No se encontró el nombre del abogado'), { status: 400 })
    }

    const lawyerIds = [...new Set([normalizedLawyerId, lawyerData.id, lawyerData.user_id].filter(Boolean).map(String))]
    let appointmentQuery = supabaseClient
      .from('appointments')
      .select('id, email, name, user_id')
      .eq('email', normalizedEmail)
      .in('lawyer_id', lawyerIds)
    if (requestedAppointmentId) {
      appointmentQuery = appointmentQuery.eq('id', String(requestedAppointmentId).trim())
    }
    const { data: appointmentRows, error: appointmentError } = await appointmentQuery
      .order('created_at', { ascending: false })
      .limit(1)

    if (appointmentError) throw appointmentError
    const appointment = Array.isArray(appointmentRows) ? appointmentRows[0] : null
    if (!appointment?.id) {
      throw Object.assign(new Error('No se encontraron citas para este cliente y abogado'), { status: 404 })
    }

    const authRole = String(authUser.app_metadata?.role || '').trim().toLowerCase()
    const isPlatformAdmin = authRole === 'admin' || authRole === 'superadmin'
    const isAppointmentOwner = Boolean(appointment.user_id) && String(appointment.user_id) === String(authUser.id)
    if (!isPlatformAdmin && !isAppointmentOwner) {
      throw Object.assign(new Error('No autorizado para emitir una reseña de esta cita'), { status: 403 })
    }

    const resend = new Resend(Deno.env.get('RESEND_API_KEY'))

    // Crear un token de reseña
    const reviewToken = crypto.randomUUID()
    const expiresAt = new Date()
    expiresAt.setDate(expiresAt.getDate() + 7)

    // Guardar el token en la base de datos
    const { error: tokenError } = await supabaseClient
      .from('review_tokens')
      .insert({
        appointment_id: appointment.id,
        lawyer_id: lawyerData.id,
        token: reviewToken,
        expires_at: expiresAt.toISOString(),
        used: false
      })

    if (tokenError) throw tokenError

    const reviewUrl = `https://legalup.cl/review?token=${reviewToken}`
    
    // Extraer el primer nombre del email
    const clientFirstName = normalizedEmail.split('@')[0].split('.')[0] || 'Cliente'

    await resend.emails.send({
      from: 'LegalUp <hola@legalup.cl>',
      reply_to: 'hola@legalup.cl',
      to: normalizedEmail,
      subject: '¿Cómo fue tu experiencia con el abogado?',
      html: `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="UTF-8">
        <title>Califica al Abogado</title>
      </head>
      <body>
        <div style="max-width: 600px; margin: 0 auto; font-family: 'Inter', Arial, sans-serif; color: #101820;">
          <div style="text-align: center; padding: 30px 20px;">
             <div style="text-align:center;margin-bottom:28px;">
                <img src="https://legalup.cl/apple-touch-icon.png" alt="LegalUp" style="height:40px;width:40px;vertical-align:middle;margin-right:10px;border:0;" />
                <span style="color:#1a202c;font-size:22px;font-weight:800;vertical-align:middle;">LegalUp</span>
              </div>
          </div>
          
          <div style="background-color: #ffffff; padding: 30px; border-radius: 4px; border: 1px solid #e2e8f0;">
            <h1 style="color: #101820; margin: 0 0 20px 0; font-size: 22px;">¡Escribe una reseña!</h1>
            <p style="color: #475569; line-height: 1.6; font-size: 16px;">Hola ${clientFirstName},</p>
            <p style="color: #475569; line-height: 1.6;">Esperamos que tu cita con el abogado <strong>${resolvedLawyerName}</strong> haya sido de gran ayuda.</p>
            <p style="color: #475569; line-height: 1.6;">Tu opinión es fundamental para nosotros y para otros usuarios que buscan asesoría legal de calidad.</p>
            <div style="text-align: center; margin: 30px 0;">
              <a href="${reviewUrl}" style="background-color: #101820; color: white; padding: 12px 25px; text-decoration: none; border-radius: 6px; font-weight: bold;">
                Dejar mi reseña ahora
              </a>
            </div>
            <p style="color: #666; font-size: 14px; text-align: center;">Este enlace será válido por 7 días.</p>
            <p style="color: #475569; line-height: 1.6; margin: 0; margin-top: 20px;">¡Saludos! 👋</p>
            <p style="color: #475569; line-height: 1.6; margin: 0; font-weight: 500;">Equipo de LegalUp</p>
          </div>
          
          <div style="text-align: center; margin-top: 30px; font-size: 12px; color: #6b7280; line-height: 1.5;">
            <p style="margin: 5px 0;">Si tienes alguna pregunta, no dudes en contactarnos en <a href="mailto:soporte@legalup.cl" style="color: #2563eb; text-decoration: none;">soporte@legalup.cl</a></p>
            <p style="margin: 5px 0;">© ${new Date().getFullYear()} LegalUp. Todos los derechos reservados.</p>
            <p style="margin: 5px 0; font-size: 11px; color: #9ca3af;">Este es un correo automático, por favor no respondas a este mensaje.</p>
          </div>
        </div>
      </body>
      </html>
      `
    })

    return new Response(
      JSON.stringify({ 
        success: true,
        email: normalizedEmail,
        lawyerId: lawyerData.id,
        appointmentId: appointment.id,
        reviewUrl,
        message: 'Email de reseña enviado correctamente'
      }),
      { headers: { ...corsHeaders } }
    )

  } catch (error) {
    const status = typeof error?.status === 'number' ? error.status : 500
    console.error('Error:', error)
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : String(error) }),
      { status, headers: { ...corsHeaders } }
    )
  }
})
