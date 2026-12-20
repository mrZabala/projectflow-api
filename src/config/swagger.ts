export const swaggerDocument = {
  openapi: '3.0.3',
  info: {
    title: 'ProjectFlow SaaS API',
    version: '1.1.0',
    description:
      'API Multi-Tenant para gestión de proyectos estilo Azure DevOps. Incluye Autenticación separada (Clientes vs BackOffice), cuotas por dueño, empresas, proyectos y solicitudes de recuperación de contraseña.',
  },
  servers: [{ url: 'http://localhost:4000', description: 'Servidor Local' }],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
      },
    },
    schemas: {
      LoginRequest: {
        type: 'object',
        required: ['email', 'password'],
        properties: {
          email: { type: 'string', example: 'carlos@empresaa.com' },
          password: { type: 'string', example: 'Temp1234!' },
          company_slug: { type: 'string', nullable: true, example: 'cuadreenv' },
        },
      },
      AdminLoginRequest: {
        type: 'object',
        required: ['email', 'password'],
        properties: {
          email: { type: 'string', example: 'admin@projectflow.app' },
          password: { type: 'string', example: 'Admin1234!' },
          remember_me: { type: 'boolean', default: true },
        },
      },
      CreateOwnerRequest: {
        type: 'object',
        required: [
          'full_name',
          'email',
          'password',
          'max_companies',
          'max_projects_per_company',
          'max_employees',
          'company_name',
          'company_slug',
          'email_domain',
        ],
        properties: {
          full_name: { type: 'string', example: 'Carlos Méndez' },
          email: { type: 'string', example: 'carlos@empresaa.com' },
          password: { type: 'string', example: 'Temp1234!' },
          max_companies: { type: 'integer', example: 2 },
          max_projects_per_company: { type: 'integer', example: 5 },
          max_employees: { type: 'integer', example: 20 },
          company_name: { type: 'string', example: 'CuadreEnv SRL' },
          company_slug: { type: 'string', example: 'cuadreenv' },
          email_domain: { type: 'string', example: 'cuadreenv.app' },
        },
      },
      UpdateOwnerRequest: {
        type: 'object',
        properties: {
          full_name: { type: 'string', example: 'Carlos Méndez Updated' },
          max_companies: { type: 'integer', example: 3 },
          max_projects_per_company: { type: 'integer', example: 6 },
          max_employees: { type: 'integer', example: 30 },
        },
      },
      CreateCompanyRequest: {
        type: 'object',
        required: ['name', 'slug', 'email_domain'],
        properties: {
          name: { type: 'string', example: 'CuadreEnv SRL' },
          slug: { type: 'string', example: 'cuadreenv' },
          email_domain: { type: 'string', example: 'cuadreenv.app' },
          description: { type: 'string', example: 'Plataforma logística y envíos' },
        },
      },
      UpdateCompanyRequest: {
        type: 'object',
        properties: {
          name: { type: 'string', example: 'CuadreEnv Global' },
          description: { type: 'string', nullable: true, example: 'Organización principal' },
          email_domain: { type: 'string', example: 'cuadreenv.com' },
        },
      },
      CreateProjectRequest: {
        type: 'object',
        required: ['name', 'slug'],
        properties: {
          name: { type: 'string', example: 'CuadreEnv Core' },
          slug: { type: 'string', example: 'cuadreenv-core' },
          description: { type: 'string', example: 'Sistema central para la gestión y conciliación de envíos' },
          process_template: { type: 'string', enum: ['SCRUM', 'KANBAN', 'AGILE'], default: 'SCRUM' },
          visibility: { type: 'string', enum: ['PRIVATE', 'PUBLIC'], default: 'PRIVATE' },
        },
      },
      UpdateProjectRequest: {
        type: 'object',
        properties: {
          name: { type: 'string', example: 'CuadreEnv Core v2' },
          description: { type: 'string', nullable: true },
          visibility: { type: 'string', enum: ['PRIVATE', 'PUBLIC'] },
          status: { type: 'string', enum: ['ACTIVE', 'ARCHIVED'] },
        },
      },
      PasswordResetRequest: {
        type: 'object',
        required: ['email'],
        properties: {
          email: { type: 'string', example: 'carlos@empresaa.com' },
          reason: { type: 'string', example: 'Olvidé mi contraseña de acceso' },
        },
      },
      ResolveResetRequest: {
        type: 'object',
        required: ['temporary_password'],
        properties: {
          temporary_password: { type: 'string', example: 'NuevaTemp2026!' },
        },
      },
      CreateEmployeeRequest: {
        type: 'object',
        required: ['full_name', 'email', 'password'],
        properties: {
          full_name: { type: 'string', example: 'María Pérez' },
          email: { type: 'string', example: 'maria@cuadreenv.app' },
          password: { type: 'string', example: 'Temp1234!' },
          access_level: { type: 'string', enum: ['BASIC', 'STAKEHOLDER'], default: 'BASIC' },
          project_ids: {
            type: 'array',
            items: {
              type: 'object',
              required: ['project_id', 'role_id'],
              properties: {
                project_id: { type: 'string', format: 'uuid' },
                role_id: { type: 'string', format: 'uuid' },
              },
            },
          },
        },
      },
      UpdateEmployeeRequest: {
        type: 'object',
        properties: {
          full_name: { type: 'string' },
          access_level: { type: 'string', enum: ['BASIC', 'STAKEHOLDER'] },
          status: { type: 'string', enum: ['ACTIVE', 'DISABLED'] },
        },
      },
      AddProjectMemberRequest: {
        type: 'object',
        required: ['user_id', 'role_id'],
        properties: {
          user_id: { type: 'string', format: 'uuid' },
          role_id: { type: 'string', format: 'uuid' },
        },
      },
      UpdateProjectMemberRequest: {
        type: 'object',
        required: ['role_id'],
        properties: {
          role_id: { type: 'string', format: 'uuid' },
        },
      },
      AddProjectAdminRequest: {
        type: 'object',
        required: ['user_id'],
        properties: { user_id: { type: 'string', format: 'uuid' } },
      },
      CreateTeamRequest: {
        type: 'object',
        required: ['name'],
        properties: {
          name: { type: 'string', example: 'Backend Core' },
          description: { type: 'string', example: 'Equipo responsable de APIs e integraciones' },
          member_ids: { type: 'array', items: { type: 'string', format: 'uuid' } },
          admin_ids: { type: 'array', items: { type: 'string', format: 'uuid' } },
          add_admins_as_members: { type: 'boolean', default: true },
          role_id: { type: 'string', format: 'uuid', nullable: true },
        },
      },
      UpdateGroupPermissionsRequest: {
        type: 'object',
        required: ['permissions'],
        properties: {
          permissions: {
            type: 'array',
            items: {
              type: 'object',
              required: ['permission_id', 'effect'],
              properties: {
                permission_id: { type: 'string', format: 'uuid' },
                effect: { type: 'string', enum: ['ALLOW', 'DENY', 'NOT_SET'] },
              },
            },
          },
        },
      },
    },
  },
  paths: {
    '/api/auth/login': {
      post: {
        tags: ['Auth'],
        summary: 'Iniciar sesión de clientes (OWNER sin slug, EMPLOYEE con slug). Rechaza SUPER_ADMIN.',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/LoginRequest' } } },
        },
        responses: {
          '200': { description: 'Login exitoso' },
          '401': { description: 'Credenciales inválidas' },
          '403': { description: 'Cuenta desactivada' },
        },
      },
    },
    '/api/auth/admin/login': {
      post: {
        tags: ['Auth'],
        summary: 'Iniciar sesión administrativo (exclusivo SUPER_ADMIN)',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/AdminLoginRequest' } } },
        },
        responses: {
          '200': { description: 'Login administrativo exitoso' },
          '401': { description: 'Credenciales inválidas' },
          '429': { description: 'Demasiados intentos' },
        },
      },
    },
    '/api/auth/me': {
      get: {
        tags: ['Auth'],
        summary: 'Obtener usuario autenticado y permisos',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Perfil del usuario' } },
      },
    },
    '/api/auth/refresh': {
      post: {
        tags: ['Auth'],
        summary: 'Renovar accessToken usando cookie HttpOnly',
        responses: { '200': { description: 'Token renovado' } },
      },
    },
    '/api/auth/logout': {
      post: {
        tags: ['Auth'],
        summary: 'Cerrar sesión y revocar refresh token',
        responses: { '200': { description: 'Sesión cerrada' } },
      },
    },
    '/api/auth/request-password-reset': {
      post: {
        tags: ['Auth'],
        summary: 'Solicitar cambio de contraseña (solo Dueños -> BackOffice)',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/PasswordResetRequest' } } },
        },
        responses: { '200': { description: 'Respuesta genérica segura' } },
      },
    },
    '/api/auth/change-password': {
      post: {
        tags: ['Auth'],
        summary: 'Cambiar contraseña del usuario autenticado',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Contraseña actualizada' } },
      },
    },
    '/api/companies': {
      get: {
        tags: ['Companies'],
        summary: 'Listar empresas del usuario (OWNER: todas sus empresas; EMPLOYEE: su empresa)',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Listado de empresas con conteos de proyectos y empleados' } },
      },
      post: {
        tags: ['Companies'],
        summary: 'Crear una nueva empresa (solo OWNER, valida max_companies)',
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/CreateCompanyRequest' } } },
        },
        responses: {
          '201': { description: 'Empresa creada' },
          '400': { description: 'Cuota alcanzada o datos inválidos' },
          '409': { description: 'Slug duplicado' },
        },
      },
    },
    '/api/companies/{companyId}': {
      patch: {
        tags: ['Companies'],
        summary: 'Actualizar empresa (solo OWNER propietario)',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'companyId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/UpdateCompanyRequest' } } },
        },
        responses: {
          '200': { description: 'Empresa actualizada' },
          '403': { description: 'Acceso denegado' },
        },
      },
    },
    '/api/companies/{companyId}/projects': {
      get: {
        tags: ['Projects'],
        summary: 'Listar proyectos paginados y filtrados de una empresa',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'companyId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 9 } },
          { name: 'search', in: 'query', schema: { type: 'string' } },
          { name: 'visibility', in: 'query', schema: { type: 'string', enum: ['PRIVATE', 'PUBLIC'] } },
          { name: 'process_template', in: 'query', schema: { type: 'string', enum: ['SCRUM', 'KANBAN', 'AGILE'] } },
          { name: 'status', in: 'query', schema: { type: 'string', enum: ['ACTIVE', 'ARCHIVED'] } },
        ],
        responses: { '200': { description: 'Lista paginada de proyectos' } },
      },
      post: {
        tags: ['Projects'],
        summary: 'Crear proyecto en una empresa (valida cuota max_projects_per_company)',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'companyId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/CreateProjectRequest' } } },
        },
        responses: {
          '201': { description: 'Proyecto creado' },
          '400': { description: 'Cuota alcanzada o datos inválidos' },
          '403': { description: 'Sin permiso project.create' },
          '409': { description: 'Slug de proyecto duplicado en la empresa' },
        },
      },
    },
    '/api/companies/{companyId}/projects/{projectId}': {
      get: {
        tags: ['Projects'],
        summary: 'Obtener detalle de un proyecto y su conteo de miembros',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'companyId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'projectId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: { '200': { description: 'Detalle del proyecto' } },
      },
      patch: {
        tags: ['Projects'],
        summary: 'Actualizar proyecto',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'companyId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'projectId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/UpdateProjectRequest' } } },
        },
        responses: { '200': { description: 'Proyecto actualizado' } },
      },
      delete: {
        tags: ['Projects'],
        summary: 'Eliminar proyecto (OWNER o permiso project.delete)',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'companyId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'projectId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: { '200': { description: 'Proyecto eliminado' } },
      },
    },
    '/api/companies/{companyId}/employees': {
      get: {
        tags: ['Employees'],
        summary: 'Listar empleados de una empresa (paginado y filtrado, con proyectos asignados)',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'companyId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 10 } },
          { name: 'search', in: 'query', schema: { type: 'string' } },
          { name: 'access_level', in: 'query', schema: { type: 'string', enum: ['BASIC', 'STAKEHOLDER'] } },
          { name: 'status', in: 'query', schema: { type: 'string', enum: ['ACTIVE', 'DISABLED', 'INVITED'] } },
        ],
        responses: { '200': { description: 'Lista paginada de empleados' } },
      },
      post: {
        tags: ['Employees'],
        summary: 'Crear empleado en la empresa (valida cuota y dominio institucional; asigna proyectos opcionales en transacción)',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'companyId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/CreateEmployeeRequest' } } },
        },
        responses: {
          '201': { description: 'Empleado creado' },
          '400': { description: 'Cuota alcanzada o dominio inválido' },
          '409': { description: 'Correo duplicado en la empresa' },
        },
      },
    },
    '/api/companies/{companyId}/employees/{employeeId}': {
      patch: {
        tags: ['Employees'],
        summary: 'Actualizar empleado (si se desactiva, revoca sus refresh_tokens)',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'companyId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'employeeId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/UpdateEmployeeRequest' } } },
        },
        responses: { '200': { description: 'Empleado actualizado' } },
      },
    },
    '/api/companies/{companyId}/projects/roles': {
      get: {
        tags: ['Project Members'],
        summary: 'Listar roles disponibles de alcance PROJECT',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'companyId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: { '200': { description: 'Roles de proyecto' } },
      },
    },
    '/api/companies/{companyId}/projects/{projectId}/members': {
      get: {
        tags: ['Project Members'],
        summary: 'Listar miembros asignados a un proyecto (paginado)',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'companyId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'projectId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 10 } },
          { name: 'search', in: 'query', schema: { type: 'string' } },
          { name: 'role_id', in: 'query', schema: { type: 'string', format: 'uuid' } },
        ],
        responses: { '200': { description: 'Lista paginada de miembros' } },
      },
      post: {
        tags: ['Project Members'],
        summary: 'Asignar empleado existente de la empresa al proyecto con un rol',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'companyId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'projectId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/AddProjectMemberRequest' } } },
        },
        responses: {
          '201': { description: 'Miembro asignado' },
          '409': { description: 'Usuario ya es miembro del proyecto' },
        },
      },
    },
    '/api/companies/{companyId}/projects/{projectId}/members/{userId}': {
      patch: {
        tags: ['Project Members'],
        summary: 'Cambiar el rol de un miembro dentro del proyecto',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'companyId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'projectId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'userId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/UpdateProjectMemberRequest' } } },
        },
        responses: { '200': { description: 'Rol actualizado' } },
      },
      delete: {
        tags: ['Project Members'],
        summary: 'Quitar empleado del proyecto (sin eliminarlo de la empresa)',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'companyId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'projectId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'userId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: { '200': { description: 'Miembro removido del proyecto' } },
      },
    },
    '/api/companies/{companyId}/projects/{projectId}/admins': {
      get: {
        tags: ['Project Settings'],
        summary: 'Listar administradores (líderes) del proyecto',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'companyId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'projectId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: { '200': { description: 'Lista de administradores' } },
      },
      post: {
        tags: ['Project Settings'],
        summary: 'Asignar rol Project Admin a un empleado de la empresa',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'companyId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'projectId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/AddProjectAdminRequest' } } },
        },
        responses: { '201': { description: 'Administrador asignado' }, '409': { description: 'Ya es administrador' } },
      },
    },
    '/api/companies/{companyId}/projects/{projectId}/admins/{userId}': {
      delete: {
        tags: ['Project Settings'],
        summary: 'Remover rol Project Admin de un usuario en el proyecto',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'companyId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'projectId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'userId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: { '200': { description: 'Administrador removido' } },
      },
    },
    '/api/companies/{companyId}/projects/{projectId}/teams': {
      get: {
        tags: ['Project Settings'],
        summary: 'Listar equipos (Teams) del proyecto paginados',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'companyId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'projectId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 10 } },
          { name: 'search', in: 'query', schema: { type: 'string' } },
        ],
        responses: { '200': { description: 'Lista paginada de equipos' } },
      },
      post: {
        tags: ['Project Settings'],
        summary: 'Crear equipo dentro del proyecto',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'companyId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'projectId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/CreateTeamRequest' } } },
        },
        responses: { '201': { description: 'Equipo creado' }, '409': { description: 'Nombre duplicado' } },
      },
    },
    '/api/companies/{companyId}/projects/{projectId}/teams/{teamId}': {
      patch: {
        tags: ['Project Settings'],
        summary: 'Actualizar equipo',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'companyId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'projectId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'teamId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: { '200': { description: 'Equipo actualizado' } },
      },
      delete: {
        tags: ['Project Settings'],
        summary: 'Eliminar equipo',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'companyId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'projectId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'teamId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: { '200': { description: 'Equipo eliminado' } },
      },
    },
    '/api/companies/{companyId}/projects/{projectId}/groups': {
      get: {
        tags: ['Project Settings'],
        summary: 'Listar grupos de permisos y equipos del proyecto',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'companyId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'projectId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: { '200': { description: 'Lista de grupos' } },
      },
    },
    '/api/companies/{companyId}/projects/{projectId}/groups/{roleId}/permissions': {
      get: {
        tags: ['Project Settings'],
        summary: 'Obtener matriz de permisos (General / Boards) con estado ALLOW / DENY / NOT_SET',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'companyId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'projectId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'roleId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: { '200': { description: 'Matriz de permisos' } },
      },
      put: {
        tags: ['Project Settings'],
        summary: 'Actualizar matriz de permisos del grupo (NOT_SET elimina la fila)',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'companyId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'projectId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'roleId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/UpdateGroupPermissionsRequest' } } },
        },
        responses: { '200': { description: 'Permisos actualizados' } },
      },
    },
    '/api/companies/{companyId}/projects/{projectId}/backlog/import/preview': {
      post: {
        tags: ['Backlog Import'],
        summary: 'Previsualizar y validar archivo de backlog (.json, .csv, .xlsx, .pdf) sin guardar en BD',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'companyId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'projectId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        requestBody: {
          required: true,
          content: {
            'multipart/form-data': {
              schema: {
                type: 'object',
                properties: { file: { type: 'string', format: 'binary' } },
              },
            },
          },
        },
        responses: { '200': { description: 'Resultado de previsualización y validación' } },
      },
    },
    '/api/companies/{companyId}/projects/{projectId}/backlog/import/confirm': {
      post: {
        tags: ['Backlog Import'],
        summary: 'Confirmar e importar ítems al backlog en transacción SQL (crea Area Paths y resuelve jerarquía)',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'companyId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'projectId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: { '201': { description: 'Ítems importados correctamente' } },
      },
    },
    '/api/companies/{companyId}/projects/{projectId}/backlog/import/template': {
      get: {
        tags: ['Backlog Import'],
        summary: 'Descargar plantilla de ejemplo (json, csv o xlsx)',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'companyId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'projectId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'format', in: 'query', schema: { type: 'string', enum: ['json', 'csv', 'xlsx'], default: 'json' } },
        ],
        responses: { '200': { description: 'Archivo de plantilla' } },
      },
    },
    '/api/companies/{companyId}/projects/{projectId}/my-permissions': {
      get: {
        tags: ['Project Settings'],
        summary: 'Obtener rol y permisos efectivos del usuario actual en el proyecto',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'companyId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'projectId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: { '200': { description: 'Rol y lista de permisos efectivos' } },
      },
    },
    '/api/companies/{companyId}/projects/{projectId}/area-paths': {
      get: {
        tags: ['Area Paths'],
        summary: 'Listar rutas de área (plana y árbol jerárquico)',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'companyId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'projectId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: { '200': { description: 'Listado de area paths' } },
      },
      post: {
        tags: ['Area Paths'],
        summary: 'Crear área o sub-área (requiere board.configure)',
        security: [{ bearerAuth: [] }],
        responses: { '201': { description: 'Área creada' } },
      },
    },
    '/api/companies/{companyId}/projects/{projectId}/area-paths/{areaPathId}': {
      delete: {
        tags: ['Area Paths'],
        summary: 'Eliminar área (requiere board.configure)',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Área eliminada' } },
      },
    },
    '/api/companies/{companyId}/projects/{projectId}/sprints': {
      get: {
        tags: ['Sprints'],
        summary: 'Listar sprints con conteo de work items y suma de story points',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Listado de sprints' } },
      },
      post: {
        tags: ['Sprints'],
        summary: 'Crear sprint (requiere sprint.manage)',
        security: [{ bearerAuth: [] }],
        responses: { '201': { description: 'Sprint creado' } },
      },
    },
    '/api/companies/{companyId}/projects/{projectId}/sprints/{sprintId}': {
      patch: {
        tags: ['Sprints'],
        summary: 'Editar configuración del Sprint (nombre, objetivo, fechas, capacidad, WIP, rollover) o iniciar',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Sprint actualizado' } },
      },
      delete: {
        tags: ['Sprints'],
        summary: 'Eliminar sprint y liberar sus work items al backlog',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Sprint eliminado' } },
      },
    },
    '/api/companies/{companyId}/projects/{projectId}/sprints/{sprintId}/detail': {
      get: {
        tags: ['Sprints'],
        summary: 'Obtener detalle, KPIs, tareas y participantes del Sprint',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Detalle del Sprint' }, '404': { description: 'Sprint no encontrado' } },
      },
    },
    '/api/companies/{companyId}/projects/{projectId}/sprints/{sprintId}/items': {
      post: {
        tags: ['Sprints'],
        summary: 'Agregar tareas existentes o crear una tarea dentro del Sprint',
        security: [{ bearerAuth: [] }],
        responses: { '201': { description: 'Tarea creada en el Sprint' }, '200': { description: 'Tareas agregadas' } },
      },
    },
    '/api/companies/{companyId}/projects/{projectId}/sprints/{sprintId}/items/{itemId}': {
      delete: {
        tags: ['Sprints'],
        summary: 'Sacar una tarea del Sprint y devolverla al Backlog',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Tarea devuelta al Backlog' } },
      },
    },
    '/api/companies/{companyId}/projects/{projectId}/sprints/{sprintId}/complete': {
      post: {
        tags: ['Sprints'],
        summary: 'Completar Sprint y mover las tareas incompletas al Backlog o al siguiente Sprint',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Sprint completado' } },
      },
    },
    '/api/companies/{companyId}/projects/{projectId}/sprints/{sprintId}/participants': {
      put: {
        tags: ['Sprints'],
        summary: 'Reemplazar la lista de participantes del Sprint',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Participantes actualizados' } },
      },
    },
    '/api/companies/{companyId}/projects/{projectId}/work-items': {
      get: {
        tags: ['Work Items'],
        summary: 'Listar Work Items (sprint_id=all|none|uuid, type, state, assigned_to=me|uuid, is_blocked, search; page activa paginación de servidor)',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'page', in: 'query', schema: { type: 'integer', minimum: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
        ],
        responses: { '200': { description: 'Listado de work items' } },
      },
      post: {
        tags: ['Work Items'],
        summary: 'Crear Work Item (requiere workitem.create; valida assigned_to como miembro del proyecto)',
        security: [{ bearerAuth: [] }],
        responses: { '201': { description: 'Work Item creado' } },
      },
    },
    '/api/companies/{companyId}/projects/{projectId}/work-items/bulk': {
      post: {
        tags: ['Work Items'],
        summary: 'Crear hasta 200 Work Items en una transacción SQL',
        security: [{ bearerAuth: [] }],
        responses: { '201': { description: 'Work Items creados' }, '400': { description: 'Datos inválidos' } },
      },
    },
    '/api/companies/{companyId}/projects/{projectId}/backlog/move-to-sprint': {
      post: {
        tags: ['Backlogs'],
        summary: 'Planificar tareas seleccionadas de varios Backlogs en un Sprint nuevo o existente, agregando participantes',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Tareas asignadas al Sprint' } },
      },
    },
    '/api/companies/{companyId}/projects/{projectId}/backlogs/{backlogId}/move-to-sprint': {
      post: {
        tags: ['Backlogs'],
        summary: 'Planificar tareas de un Backlog en un Sprint nuevo o existente, agregando participantes',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Tareas asignadas al Sprint' } },
      },
    },
    '/api/companies/{companyId}/projects/{projectId}/work-items/{itemId}': {
      patch: {
        tags: ['Work Items'],
        summary: 'Editar Work Item (requiere workitem.edit)',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Work Item actualizado' } },
      },
      delete: {
        tags: ['Work Items'],
        summary: 'Eliminar Work Item (requiere workitem.delete)',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Work Item eliminado' } },
      },
    },
    '/api/companies/{companyId}/projects/{projectId}/work-items/{itemId}/state': {
      patch: {
        tags: ['Work Items'],
        summary: 'Cambiar estado en el Kanban (requiere workitem.move_state)',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Estado actualizado' } },
      },
    },
    '/api/companies/{companyId}/projects/{projectId}/work-items/{itemId}/assign': {
      patch: {
        tags: ['Work Items'],
        summary: 'Asignar o desasignar Work Item a un miembro del proyecto (requiere workitem.edit)',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Asignación actualizada' } },
      },
    },
    '/api/companies/{companyId}/projects/{projectId}/backlog/reorder': {
      patch: {
        tags: ['Work Items'],
        summary: 'Reordenar backlog en transacción SQL (requiere backlog.reorder)',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Backlog reordenado' } },
      },
    },
    '/api/companies/{companyId}/projects/{projectId}/backlogs': {
      get: { tags: ['Backlogs'], summary: 'Listar backlogs con conteo total, completadas y pendientes', security: [{ bearerAuth: [] }], responses: { '200': { description: 'OK' } } },
      post: { tags: ['Backlogs'], summary: 'Crear backlog nombrado (requiere workitem.create)', security: [{ bearerAuth: [] }], responses: { '201': { description: 'Creado' } } },
    },
    '/api/companies/{companyId}/projects/{projectId}/backlogs/{backlogId}/status': {
      patch: { tags: ['Backlogs'], summary: 'Activar o desactivar backlog (ACTIVE | INACTIVE)', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Actualizado' } } },
    },
    '/api/companies/{companyId}/projects/{projectId}/backlogs/{backlogId}/assign-to-sprint': {
      post: { tags: ['Backlogs'], summary: 'Asignar backlog completo (pendientes) o item_ids específicos a un Sprint', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Asignado' } } },
    },
    '/api/companies/{companyId}/projects/{projectId}/work-items/{itemId}/comments': {
      post: { tags: ['Work Items'], summary: 'Agregar comentario en Discussion', security: [{ bearerAuth: [] }], responses: { '201': { description: 'Comentario agregado' } } },
    },
    '/api/companies/{companyId}/projects/{projectId}/work-items/{itemId}/links': {
      post: { tags: ['Work Items'], summary: 'Vincular tarea relacionada (PARENT | CHILD | RELATED | BLOCKS)', security: [{ bearerAuth: [] }], responses: { '201': { description: 'Vínculo creado' } } },
    },
    '/api/companies/{companyId}/projects/{projectId}/dependencies': {
      get: {
        tags: ['Dependencies'],
        summary: 'Listar dependencias BLOCKS del proyecto con resumen KPI y filtros (status, sprint_id, assigned_to, search)',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'companyId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'projectId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'status', in: 'query', schema: { type: 'string', enum: ['BLOCKED', 'UNBLOCKED'] } },
          { name: 'sprint_id', in: 'query', schema: { type: 'string' } },
          { name: 'assigned_to', in: 'query', schema: { type: 'string' } },
          { name: 'search', in: 'query', schema: { type: 'string' } },
        ],
        responses: { '200': { description: 'Resumen y listado de dependencias' } },
      },
      post: {
        tags: ['Dependencies'],
        summary: 'Crear dependencia BLOCKS con detección de ciclos (requiere workitem.edit)',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'companyId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'projectId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: {
          '201': { description: 'Dependencia creada' },
          '400': { description: 'Auto-bloqueo o bloqueo circular' },
          '409': { description: 'Dependencia duplicada' },
        },
      },
    },
    '/api/companies/{companyId}/projects/{projectId}/dependencies/{linkId}': {
      delete: {
        tags: ['Dependencies'],
        summary: 'Eliminar relación de bloqueo (requiere workitem.edit)',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'companyId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'projectId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'linkId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: { '200': { description: 'Dependencia eliminada' } },
      },
    },
    '/api/companies/{companyId}/projects/{projectId}/reports/user-performance': {
      get: { tags: ['Reports'], summary: 'Reporte de rendimiento por usuario (Cycle Time, Lead Time, tasa de cumplimiento, auto-asignadas y esfuerzo)', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Reporte generado' } } },
    },
    '/api/companies/{companyId}/projects/{projectId}/reports/overview': {
      get: { tags: ['Reports'], summary: 'Resumen de salud del proyecto (KPIs, por tipo, por estado y top bloqueadores)', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Resumen generado' } } },
    },
    '/api/companies/{companyId}/projects/{projectId}/reports/burndown': {
      get: { tags: ['Reports'], summary: 'Serie diaria del Burndown Chart del sprint (ideal vs real)', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Serie generada' } } },
    },
    '/api/companies/{companyId}/projects/{projectId}/reports/export': {
      get: { tags: ['Reports'], summary: 'Exportar reporte de rendimiento o resumen en CSV o XLSX', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Archivo descargable' } } },
    },
    '/api/companies/{companyId}/projects/{projectId}/performance/teams': {
      get: {
        tags: ['Performance'],
        summary: 'Métricas agregadas por equipo, calculadas desde el trabajo asignado a sus miembros',
        description: 'Acceso completo para OWNER, Project Admin y report.view_performance; Team Leader solo consulta sus equipos. WAITING_CLIENT se descuenta del Cycle Time, RESTROOM no se consulta y excusas aprobadas se excluyen de la capacidad.',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'companyId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'projectId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'sprint_id', in: 'query', schema: { type: 'string', format: 'uuid' } },
          { name: 'from', in: 'query', schema: { type: 'string', format: 'date' } },
          { name: 'to', in: 'query', schema: { type: 'string', format: 'date' } },
          { name: 'team_id', in: 'query', schema: { type: 'string', format: 'uuid' } },
        ],
        responses: {
          '200': { description: 'Métricas de los equipos visibles al usuario' },
          '403': { description: 'Sin acceso a métricas de equipos' },
        },
      },
    },
    '/api/companies/{companyId}/projects/{projectId}/performance/users': {
      get: {
        tags: ['Performance'],
        summary: 'Listado paginado de rendimiento individual',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'companyId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'projectId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'team_id', in: 'query', schema: { type: 'string', format: 'uuid' } },
          { name: 'role', in: 'query', schema: { type: 'string' } },
          { name: 'search', in: 'query', schema: { type: 'string' } },
          { name: 'sprint_id', in: 'query', schema: { type: 'string', format: 'uuid' } },
          { name: 'from', in: 'query', schema: { type: 'string', format: 'date' } },
          { name: 'to', in: 'query', schema: { type: 'string', format: 'date' } },
          { name: 'page', in: 'query', schema: { type: 'integer', minimum: 1, default: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
        ],
        responses: {
          '200': { description: 'Personas y métricas paginadas' },
          '403': { description: 'Solo administradores, permisos Performance y Team Leaders pueden ver otras personas' },
        },
      },
    },
    '/api/companies/{companyId}/projects/{projectId}/performance/users/{userId}': {
      get: {
        tags: ['Performance'],
        summary: 'Detalle, tendencias, tareas y actividad Git de una persona',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'companyId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'projectId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'userId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'sprint_id', in: 'query', schema: { type: 'string', format: 'uuid' } },
          { name: 'from', in: 'query', schema: { type: 'string', format: 'date' } },
          { name: 'to', in: 'query', schema: { type: 'string', format: 'date' } },
          { name: 'page', in: 'query', schema: { type: 'integer', minimum: 1, default: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
        ],
        responses: { '200': { description: 'Resumen y detalle de la persona' }, '403': { description: 'Sin acceso a la persona' } },
      },
    },
    '/api/companies/{companyId}/projects/{projectId}/performance/me': {
      get: {
        tags: ['Performance'],
        summary: 'Rendimiento individual del usuario autenticado',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'companyId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'projectId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'sprint_id', in: 'query', schema: { type: 'string', format: 'uuid' } },
          { name: 'from', in: 'query', schema: { type: 'string', format: 'date' } },
          { name: 'to', in: 'query', schema: { type: 'string', format: 'date' } },
          { name: 'page', in: 'query', schema: { type: 'integer', minimum: 1, default: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
        ],
        responses: { '200': { description: 'Rendimiento personal' } },
      },
    },
    '/api/companies/{companyId}/audit-logs': {
      get: { tags: ['Audit'], summary: 'Consultar logs inmutables de auditoría de la empresa (paginado y filtrable)', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Logs y resumen' } } },
    },
    '/api/companies/{companyId}/audit-logs/export': {
      get: { tags: ['Audit'], summary: 'Exportar logs de auditoría de la empresa (csv | xlsx)', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Archivo descargable' } } },
    },
    '/api/backoffice/audit-logs': {
      get: { tags: ['Audit'], summary: 'Consultar logs globales de auditoría (Solo SUPER_ADMIN)', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Logs y resumen' } } },
    },
    '/api/backoffice/audit-logs/export': {
      get: { tags: ['Audit'], summary: 'Exportar logs globales de auditoría (Solo SUPER_ADMIN)', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Archivo descargable' } } },
    },
    '/api/companies/{companyId}/projects/{projectId}/repositories': {
      get: { tags: ['Git Integrations'], summary: 'Listar repositorios conectados al proyecto', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Lista de repositorios' } } },
      post: { tags: ['Git Integrations'], summary: 'Conectar repositorio Git y generar webhook_secret de un solo uso', security: [{ bearerAuth: [] }], responses: { '201': { description: 'Repositorio conectado' } } },
    },
    '/api/companies/{companyId}/projects/{projectId}/repositories/{repoId}': {
      patch: { tags: ['Git Integrations'], summary: 'Actualizar configuración del repositorio y guardar o quitar el token Code Review cifrado', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Configuración actualizada; solo indica si el token existe, nunca lo devuelve' } } },
      delete: { tags: ['Git Integrations'], summary: 'Desconectar repositorio del proyecto', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Repositorio desconectado' } } },
    },
    '/api/companies/{companyId}/projects/{projectId}/repositories/{repoId}/test-webhook': {
      post: { tags: ['Git Integrations'], summary: 'Consultar URL esperada y último evento recibido por el webhook (project.edit)', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Diagnóstico del webhook sin exponer su secreto' } } },
    },
    '/api/companies/{companyId}/repositories': {
      get: { tags: ['Git Integrations'], summary: 'Listar conexiones Git de los proyectos accesibles de la organización', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Lista de repositorios con proyecto y configuración' } } },
    },
    '/api/companies/{companyId}/pull-requests': {
      get: { tags: ['Git Integrations'], summary: 'Listar Pull Requests paginados entre proyectos accesibles con filtros y resumen', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Pull Requests, Work Items vinculados y resumen' } } },
    },
    '/api/companies/{companyId}/projects/{projectId}/pull-requests': {
      get: { tags: ['Git Integrations'], summary: 'Listar Pull Requests paginados de un proyecto con filtros y resumen', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Pull Requests, Work Items vinculados y resumen' } } },
    },
    '/api/companies/{companyId}/projects/{projectId}/pull-requests/{prId}/files': {
      get: { tags: ['Code Review'], summary: 'Obtener archivos y diff de un Pull Request desde GitHub o GitLab', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Metadatos del Pull Request y archivos con additions, deletions y patch' }, '404': { description: 'Pull Request no encontrado' } } },
    },
    '/api/companies/{companyId}/projects/{projectId}/pull-requests/{prId}/comments': {
      get: { tags: ['Code Review'], summary: 'Listar comentarios locales de Code Review', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Comentarios con autor y ubicación opcional' } } },
      post: { tags: ['Code Review'], summary: 'Crear comentario local y publicarlo en GitHub/GitLab si hay token configurado', security: [{ bearerAuth: [] }], requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['body'], properties: { file_path: { type: 'string', maxLength: 500 }, line_number: { type: 'integer', minimum: 1 }, body: { type: 'string', minLength: 1, maxLength: 4000 } } } } } }, responses: { '201': { description: 'Comentario guardado' } } },
    },
    '/api/companies/{companyId}/projects/{projectId}/pull-requests/{prId}/review': {
      post: { tags: ['Code Review'], summary: 'Registrar una decisión de revisión y publicarla en el proveedor si hay token configurado', security: [{ bearerAuth: [] }], requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['decision'], properties: { decision: { type: 'string', enum: ['APPROVED', 'CHANGES_REQUESTED', 'COMMENT'] }, summary: { type: 'string', maxLength: 4000 } } } } } }, responses: { '200': { description: 'Revisión registrada' } } },
    },
    '/api/companies/{companyId}/projects/{projectId}/commits': {
      get: { tags: ['Git Integrations'], summary: 'Listar commits paginados del proyecto con filtros por repositorio, rama, autor y texto', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Historial de commits con cambios de archivos y Work Items vinculados' } } },
    },
    '/api/companies/{companyId}/projects/{projectId}/ceremonies': {
      get: { tags: ['Ceremonies'], summary: 'Listar ceremonias Scrum filtrables por sprint, tipo y estado', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Lista de ceremonias' } } },
      post: { tags: ['Ceremonies'], summary: 'Crear o programar una ceremonia Scrum', security: [{ bearerAuth: [] }], responses: { '201': { description: 'Ceremonia creada' } } },
    },
    '/api/companies/{companyId}/projects/{projectId}/ceremonies/{ceremonyId}': {
      patch: { tags: ['Ceremonies'], summary: 'Editar notas, participantes, acción items o datos de una ceremonia', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Ceremonia actualizada' } } },
      delete: { tags: ['Ceremonies'], summary: 'Eliminar una ceremonia Scrum', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Ceremonia eliminada' } } },
    },
    '/api/companies/{companyId}/projects/{projectId}/ceremonies/{ceremonyId}/status': {
      patch: { tags: ['Ceremonies'], summary: 'Cambiar estado de ceremonia y calcular duración al finalizar', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Estado actualizado' } } },
    },
    '/api/companies/{companyId}/projects/{projectId}/work-items/{itemId}/dev-links': {
      get: { tags: ['Git Integrations'], summary: 'Listar vínculos de desarrollo (ramas, commits, PRs) de un Work Item', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Lista de vínculos' } } },
      post: { tags: ['Git Integrations'], summary: 'Agregar vínculo manual de rama, commit o PR', security: [{ bearerAuth: [] }], responses: { '201': { description: 'Vínculo agregado' } } },
    },
    '/api/webhooks/git/{provider}/{repoId}': {
      post: { tags: ['Git Integrations'], summary: 'Receptor universal de webhooks Git (verificado por firma HMAC/token)', responses: { '200': { description: 'Webhook procesado' }, '401': { description: 'Firma inválida' } } },
    },
    '/api/companies/{companyId}/auto-assign/settings': {
      get: { tags: ['Auto-Assign'], summary: 'Obtener configuración global de Auto-Asignación y excepciones por empleado', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Configuración y overrides' } } },
      put: { tags: ['Auto-Assign'], summary: 'Actualizar configuración global de Auto-Asignación (OWNER o company.edit)', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Configuración guardada' } } },
    },
    '/api/companies/{companyId}/auto-assign/users/{userId}': {
      put: { tags: ['Auto-Assign'], summary: 'Configurar override de capacidad para un empleado', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Override actualizado' } } },
    },
    '/api/companies/{companyId}/auto-assign/suggestions': {
      get: { tags: ['Auto-Assign'], summary: 'Listar sugerencias pendientes de auto-asignación (modo SUGGEST)', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Lista de sugerencias' } } },
    },
    '/api/companies/{companyId}/auto-assign/suggestions/{logId}/respond': {
      post: { tags: ['Auto-Assign'], summary: 'Aprobar (ACCEPT) o rechazar (REJECT) una sugerencia de tarea', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Sugerencia procesada' } } },
    },
    '/api/companies/{companyId}/auto-assign/logs': {
      get: { tags: ['Auto-Assign'], summary: 'Historial paginado de auto-asignaciones (OWNER o company.edit)', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Historial paginado' } } },
    },
    '/api/companies/{companyId}/notifications': {
      get: { tags: ['Notifications'], summary: 'Listar notificaciones in-app del usuario por empresa', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Lista paginada de notificaciones' } } },
    },
    '/api/companies/{companyId}/notifications/{notificationId}/read': {
      patch: { tags: ['Notifications'], summary: 'Marcar una notificación como leída', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Notificación actualizada' } } },
    },
    '/api/companies/{companyId}/notifications/read-all': {
      post: { tags: ['Notifications'], summary: 'Marcar todas las notificaciones como leídas', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Notificaciones actualizadas' } } },
    },
    '/api/companies/{companyId}/inbox': {
      get: { tags: ['Inbox'], summary: 'Obtener Mi Día / Inbox unificado', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Tareas, bloqueos, sugerencias y menciones' } } },
    },
    '/api/companies/{companyId}/my-capacity': {
      get: { tags: ['Capacity'], summary: 'Consultar capacidad diaria propia, horas registradas, overtime y carga de Sprints activos', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Resumen personal de capacidad y carga' } } },
    },
    '/api/companies/{companyId}/attendance/settings': {
      get: { tags: ['Attendance'], summary: 'Consultar configuración de jornada de la empresa', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Configuración de jornada' } } },
      put: { tags: ['Attendance'], summary: 'Actualizar jornada diaria y política de descansos (supervisores autorizados)', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Configuración actualizada' }, '403': { description: 'Permiso insuficiente' } } },
    },
    '/api/companies/{companyId}/attendance/today': {
      get: { tags: ['Attendance'], summary: 'Consultar estado de jornada de hoy, eventos y resumen de equipo autorizado', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Estado de asistencia de hoy' } } },
    },
    '/api/companies/{companyId}/attendance/history': {
      get: { tags: ['Attendance'], summary: 'Consultar historial paginado de asistencia propio o de equipo autorizado', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Historial de asistencia' } } },
    },
    '/api/companies/{companyId}/attendance/clock-in': {
      post: { tags: ['Attendance'], summary: 'Registrar entrada de jornada', security: [{ bearerAuth: [] }], responses: { '201': { description: 'Entrada registrada' }, '409': { description: 'Ya existe una jornada de hoy' } } },
    },
    '/api/companies/{companyId}/attendance/event': {
      post: { tags: ['Attendance'], summary: 'Registrar inicio/fin de break o salida informativa al baño', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Evento registrado' }, '409': { description: 'Transición incompatible con el estado actual' } } },
    },
    '/api/companies/{companyId}/attendance/clock-out': {
      post: { tags: ['Attendance'], summary: 'Registrar salida de jornada', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Salida registrada' } } },
    },
    '/api/companies/{companyId}/requests': {
      get: { tags: ['Employee Requests'], summary: 'Listar solicitudes propias o de la empresa para supervisores', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Solicitudes paginadas' } } },
      post: { tags: ['Employee Requests'], summary: 'Crear solicitud con evidencia privada opcional (multipart/form-data, máximo 15 MB)', security: [{ bearerAuth: [] }], responses: { '201': { description: 'Solicitud creada' } } },
    },
    '/api/companies/{companyId}/requests/{requestId}/evidence': {
      get: { tags: ['Employee Requests'], summary: 'Descargar evidencia privada de una solicitud autorizada', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Archivo de evidencia' }, '403': { description: 'Permiso insuficiente' } } },
    },
    '/api/companies/{companyId}/requests/{requestId}/review': {
      patch: { tags: ['Employee Requests'], summary: 'Revisar o resolver una solicitud de empleado', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Revisión guardada' }, '403': { description: 'Permiso insuficiente' } } },
    },
    '/api/companies/{companyId}/adhoc-activities': {
      get: { tags: ['Ad-hoc Activities'], summary: 'Listar actividades operativas propias o de los proyectos supervisados', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Actividades paginadas con estado, horas y evidencia disponible' } } },
      post: { tags: ['Ad-hoc Activities'], summary: 'Reportar actividad operativa con evidencia privada opcional o enlace HTTPS', security: [{ bearerAuth: [] }], requestBody: { required: true, content: { 'multipart/form-data': { schema: { type: 'object', required: ['title', 'description', 'category', 'hours_spent'], properties: { project_id: { type: 'string', format: 'uuid' }, title: { type: 'string', maxLength: 200 }, description: { type: 'string' }, category: { type: 'string', enum: ['DATA_LOAD', 'DB_MAINTENANCE', 'URGENT_SUPPORT', 'DEPLOYMENT', 'CLIENT_REQUEST', 'OTHER'] }, work_date: { type: 'string', format: 'date' }, hours_spent: { type: 'number', maximum: 24 }, evidence_url: { type: 'string', format: 'uri' }, evidence: { type: 'string', format: 'binary' } } } } } }, responses: { '201': { description: 'Actividad reportada para revisión' } } },
    },
    '/api/companies/{companyId}/adhoc-activities/{activityId}/evidence': {
      get: { tags: ['Ad-hoc Activities'], summary: 'Descargar evidencia privada de una actividad autorizada', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Archivo de evidencia' }, '403': { description: 'Permiso insuficiente' } } },
    },
    '/api/companies/{companyId}/adhoc-activities/{activityId}/review': {
      patch: { tags: ['Ad-hoc Activities'], summary: 'Validar o rechazar una actividad con nota opcional', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Revisión guardada' }, '403': { description: 'Permiso insuficiente' } } },
    },
    '/api/companies/{companyId}/adhoc-activities/{activityId}/convert-to-task': {
      post: { tags: ['Ad-hoc Activities'], summary: 'Convertir una actividad en Work Item TASK y crear su worklog sin duplicar horas operativas', security: [{ bearerAuth: [] }], responses: { '201': { description: 'Work Item creado y actividad vinculada' } } },
    },
    '/api/companies/{companyId}/supervisor/inbox': {
      get: { tags: ['Supervisor Inbox'], summary: 'Bandeja unificada paginada de actividades Ad-hoc, solicitudes y respuestas de horas extras', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Elementos pendientes y conteos por tipo' }, '403': { description: 'Permiso supervisor.approve_requests o approvals.manage requerido' } } },
    },
    '/api/companies/{companyId}/overtime/settings': {
      get: { tags: ['Overtime'], summary: 'Consultar configuración de multiplicadores de horas extras', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Configuración de empresa o valores por defecto' } } },
      put: { tags: ['Overtime'], summary: 'Actualizar multiplicadores y base mensual (solo OWNER)', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Configuración actualizada' } } },
    },
    '/api/companies/{companyId}/overtime/assignments': {
      get: { tags: ['Overtime'], summary: 'Listar asignaciones visibles de horas extras', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Asignaciones paginadas según alcance del usuario' } } },
      post: { tags: ['Overtime'], summary: 'Asignar horas extras a usuarios o a todo un equipo (overtime.manage)', security: [{ bearerAuth: [] }], responses: { '201': { description: 'Asignaciones creadas y usuarios notificados' } } },
    },
    '/api/companies/{companyId}/overtime/assignments/{assignmentId}/respond': {
      patch: { tags: ['Overtime'], summary: 'Aceptar, rechazar o marcar completada una asignación propia', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Respuesta guardada y supervisores notificados' } } },
    },
    '/api/companies/{companyId}/overtime/calculate': {
      post: { tags: ['Overtime'], summary: 'Calcular desglose de pago de horas extras sin guardar el salario', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Tarifa hora, subtotales, multiplicadores y total' } } },
    },
    '/api/companies/{companyId}/projects/{projectId}/sprints/{sprintId}/capacity': {
      get: { tags: ['Capacity'], summary: 'Consultar capacidad, horas comprometidas, registradas y disponibles del Sprint', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Capacidad y carga del Sprint' } } },
    },
    '/api/companies/{companyId}/projects/{projectId}/capacity/users': {
      get: { tags: ['Capacity'], summary: 'Listar miembros del proyecto y su disponibilidad diaria estimada', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Capacidad del equipo' } } },
    },
    '/api/companies/{companyId}/projects/{projectId}/work-items/{itemId}/worklogs': {
      post: { tags: ['Capacity'], summary: 'Registrar horas trabajadas en una tarea asignada', security: [{ bearerAuth: [] }], responses: { '201': { description: 'Horas registradas' }, '403': { description: 'Permiso insuficiente' } } },
    },
    '/api/companies/{companyId}/projects/{projectId}/work-items/bulk/assign': {
      patch: { tags: ['Capacity'], summary: 'Asignar hasta 200 tareas seleccionadas a un miembro activo del proyecto o dejarlas sin asignar', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Asignación masiva actualizada' } } },
    },
    '/api/companies/{companyId}/projects/{projectId}/wiki/pages': {
      get: { tags: ['Project Wiki'], summary: 'Listar páginas y jerarquía de la Wiki del proyecto', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Páginas de Wiki' } } },
      post: { tags: ['Project Wiki'], summary: 'Crear una página Markdown en la Wiki del proyecto', security: [{ bearerAuth: [] }], responses: { '201': { description: 'Página creada' }, '400': { description: 'Página padre inválida' } } },
    },
    '/api/companies/{companyId}/projects/{projectId}/wiki/pages/{pageId}': {
      patch: { tags: ['Project Wiki'], summary: 'Editar título, página padre o contenido Markdown', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Página actualizada' } } },
      delete: { tags: ['Project Wiki'], summary: 'Eliminar página y dejar sus páginas hijas como raíz', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Página eliminada' } } },
    },
    '/api/companies/{companyId}/projects/{projectId}/documents': {
      get: { tags: ['Project Documents'], summary: 'Listar documentos privados del proyecto con filtros y paginación', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Documentos paginados' } } },
      post: { tags: ['Project Documents'], summary: 'Subir archivo privado (multipart/form-data, máximo 15 MB)', security: [{ bearerAuth: [] }], responses: { '201': { description: 'Documento subido' }, '400': { description: 'Archivo o metadatos inválidos' } } },
    },
    '/api/companies/{companyId}/projects/{projectId}/documents/{documentId}/download': {
      get: { tags: ['Project Documents'], summary: 'Descargar documento privado con permiso de proyecto', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Archivo descargado' } } },
    },
    '/api/companies/{companyId}/projects/{projectId}/documents/{documentId}': {
      delete: { tags: ['Project Documents'], summary: 'Eliminar documento del proyecto y su objeto privado', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Documento eliminado' } } },
    },
    '/api/companies/{companyId}/projects/{projectId}/work-items/{itemId}/waiting-client': {
      patch: { tags: ['Work Items'], summary: 'Activar o desactivar WAITING_CLIENT y ajustar la pausa de Cycle Time', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Estado actualizado' } } },
    },
    '/api/companies/{companyId}/projects/{projectId}/autopilot/risk-report': {
      get: { tags: ['Autopilot'], summary: 'Obtener riesgo del Sprint y sugerencias de rebalanceo', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Reporte de Autopilot' } } },
    },
    '/api/companies/{companyId}/projects/{projectId}/autopilot/rebalance': {
      post: { tags: ['Autopilot'], summary: 'Aplicar una reasignación sugerida por Autopilot', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Rebalanceo aplicado' } } },
    },
    '/api/companies/{companyId}/projects/{projectId}/pulse-links': {
      post: { tags: ['Client Pulse'], summary: 'Crear enlace público de solo lectura', security: [{ bearerAuth: [] }], responses: { '201': { description: 'Enlace creado una sola vez' } } },
      get: { tags: ['Client Pulse'], summary: 'Listar enlaces públicos del proyecto', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Listado de enlaces' } } },
    },
    '/api/companies/{companyId}/projects/{projectId}/pulse-links/{linkId}': {
      delete: { tags: ['Client Pulse'], summary: 'Revocar enlace público', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Enlace revocado' } } },
    },
    '/api/companies/{companyId}/projects/{projectId}/pulse-links/{linkId}/token': {
      post: { tags: ['Client Pulse'], summary: 'Rotar el token de un enlace activo y devolver su nueva URL', security: [{ bearerAuth: [] }], responses: { '200': { description: 'Token rotado; el token anterior queda invalidado' } } },
    },
    '/api/public/pulse/{token}': {
      get: { tags: ['Client Pulse'], summary: 'Consultar estado público de solo lectura', responses: { '200': { description: 'Resumen público del Sprint' }, '404': { description: 'Token inválido o expirado' } } },
    },
    '/api/backoffice/owners': {
      get: {
        tags: ['BackOffice'],
        summary: 'Listar dueños paginados',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 10 } },
          { name: 'search', in: 'query', schema: { type: 'string' } },
        ],
        responses: { '200': { description: 'Lista paginada de dueños' } },
      },
      post: {
        tags: ['BackOffice'],
        summary: 'Crear dueño y primera empresa de forma atómica (transacción SQL)',
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/CreateOwnerRequest' } } },
        },
        responses: {
          '201': { description: 'Dueño y empresa creados' },
          '409': { description: 'Correo o slug duplicado' },
        },
      },
    },
    '/api/backoffice/owners/{ownerId}': {
      patch: {
        tags: ['BackOffice'],
        summary: 'Editar datos o cuotas de un dueño',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'ownerId', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/UpdateOwnerRequest' } } },
        },
        responses: { '200': { description: 'Dueño actualizado' } },
      },
      delete: {
        tags: ['BackOffice'],
        summary: 'Eliminar dueño y en cascada sus empresas',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'ownerId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'Dueño eliminado' } },
      },
    },
    '/api/backoffice/owners/{ownerId}/status': {
      patch: {
        tags: ['BackOffice'],
        summary: 'Activar o desactivar dueño',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'ownerId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'Estado actualizado' } },
      },
    },
    '/api/backoffice/owners/{ownerId}/companies': {
      post: {
        tags: ['BackOffice'],
        summary: 'Crear empresa adicional para un dueño (valida max_companies)',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'ownerId', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/CreateCompanyRequest' } } },
        },
        responses: { '201': { description: 'Empresa creada' } },
      },
    },
    '/api/backoffice/companies': {
      get: {
        tags: ['BackOffice'],
        summary: 'Listar todas las empresas paginadas',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 10 } },
          { name: 'search', in: 'query', schema: { type: 'string' } },
        ],
        responses: { '200': { description: 'Lista paginada de empresas' } },
      },
    },
    '/api/backoffice/password-resets': {
      get: {
        tags: ['BackOffice'],
        summary: 'Listar solicitudes de cambio de contraseña',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 10 } },
        ],
        responses: { '200': { description: 'Lista paginada de solicitudes' } },
      },
    },
    '/api/backoffice/password-resets/{requestId}/resolve': {
      post: {
        tags: ['BackOffice'],
        summary: 'Resolver solicitud y asignar contraseña temporal',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'requestId', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/ResolveResetRequest' } } },
        },
        responses: { '200': { description: 'Contraseña restablecida' } },
      },
    },
    '/api/companies/{companyId}/search': {
      get: {
        tags: ['Search'],
        summary: 'Buscar proyectos, tareas, páginas Wiki, Pull Requests y empleados autorizados',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'companyId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'q', in: 'query', required: true, schema: { type: 'string', minLength: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 50 } },
        ],
        responses: { '200': { description: 'Resultados agrupados por tipo' } },
      },
    },
    '/api/companies/{companyId}/calendar': {
      get: {
        tags: ['Calendar'],
        summary: 'Listar eventos del calendario de la empresa',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'companyId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'from', in: 'query', required: true, schema: { type: 'string', format: 'date' } },
          { name: 'to', in: 'query', required: true, schema: { type: 'string', format: 'date' } },
          { name: 'limit', in: 'query', schema: { type: 'integer', maximum: 500 } },
        ],
        responses: { '200': { description: 'Eventos dentro del rango de fechas' } },
      },
    },
    '/api/companies/{companyId}/blueprints': {
      get: {
        tags: ['Blueprints'],
        summary: 'Listar plantillas de proyecto de la empresa',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Lista de plantillas' } },
      },
    },
    '/api/companies/{companyId}/blueprints/from-project/{projectId}': {
      post: {
        tags: ['Blueprints'],
        summary: 'Crear una plantilla desde un proyecto existente',
        security: [{ bearerAuth: [] }],
        responses: { '201': { description: 'Plantilla creada' } },
      },
    },
    '/api/companies/{companyId}/blueprints/{blueprintId}/instantiate': {
      post: {
        tags: ['Blueprints'],
        summary: 'Crear un proyecto a partir de una plantilla',
        security: [{ bearerAuth: [] }],
        responses: { '201': { description: 'Proyecto creado desde la plantilla' } },
      },
    },
    '/api/companies/{companyId}/blueprints/{blueprintId}': {
      delete: {
        tags: ['Blueprints'],
        summary: 'Eliminar una plantilla de proyecto',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Plantilla eliminada' } },
      },
    },
    '/api/companies/{companyId}/projects/{projectId}/automations': {
      get: {
        tags: ['Automations'],
        summary: 'Listar reglas de automatización del proyecto',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Reglas de automatización' } },
      },
      post: {
        tags: ['Automations'],
        summary: 'Crear una regla de automatización',
        security: [{ bearerAuth: [] }],
        responses: { '201': { description: 'Regla creada' } },
      },
    },
    '/api/companies/{companyId}/projects/{projectId}/automations/{ruleId}': {
      patch: {
        tags: ['Automations'],
        summary: 'Actualizar una regla de automatización',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Regla actualizada' } },
      },
      delete: {
        tags: ['Automations'],
        summary: 'Eliminar una regla de automatización',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Regla eliminada' } },
      },
    },
    '/api/companies/{companyId}/projects/{projectId}/automations/check-stale': {
      post: {
        tags: ['Automations'],
        summary: 'Ejecutar comprobación de tareas activas estancadas',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Comprobación completada' } },
      },
    },
    '/api/companies/{companyId}/outbound-webhooks': {
      get: {
        tags: ['Outbound Webhooks'],
        summary: 'Listar webhooks salientes de la empresa',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Lista de webhooks' } },
      },
      post: {
        tags: ['Outbound Webhooks'],
        summary: 'Crear un webhook saliente',
        security: [{ bearerAuth: [] }],
        responses: { '201': { description: 'Webhook creado' } },
      },
    },
    '/api/companies/{companyId}/outbound-webhooks/{webhookId}': {
      patch: {
        tags: ['Outbound Webhooks'],
        summary: 'Actualizar un webhook saliente',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Webhook actualizado' } },
      },
      delete: {
        tags: ['Outbound Webhooks'],
        summary: 'Eliminar un webhook saliente',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Webhook eliminado' } },
      },
    },
    '/api/companies/{companyId}/outbound-webhooks/{webhookId}/test': {
      post: {
        tags: ['Outbound Webhooks'],
        summary: 'Enviar una prueba al webhook saliente',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Prueba enviada' } },
      },
    },
  },
};
