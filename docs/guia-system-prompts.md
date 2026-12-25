# Guía para escribir system prompts de agentes

Investigado el 24 de diciembre de 2026. Las fuentes están al final. Lo que dice «criterio nuestro» no sale de una fuente.

## 1. La idea central

- Un prompt es parte del **contexto**. Se busca el conjunto más pequeño de información útil, no el prompt más largo (Anthropic).
- **Ni rígido ni vago**: una cadena de «si pasa X, haga Y» se rompe con lo no previsto; «sea amable» no dice nada.
- **Explique el porqué** de una regla. El modelo generaliza mejor con la razón que con «NUNCA».
- **Lo que no puede fallar va en el código**, no en el prompt. Criterio nuestro, confirmado esta semana: la doble confirmación se arregló en el código, no con más texto.

## 2. Orden recomendado

Parte de la plantilla de OpenAI (GPT-4.1), adaptada a un agente de atención. Primero lo que no cambia, al final lo que cambia en cada mensaje: la caché de prompts solo sirve para el inicio idéntico.

```
# ROL Y OBJETIVO        quién es, dónde atiende, qué resultado busca
# ESTILO                largo, trato, emojis, formato
# DATOS                 hechos del negocio (única fuente; no inventar)
# FLUJO                 cómo resolver cada caso, por subtítulos
# HERRAMIENTAS          cuándo usar cada una (no sus parámetros)
# LÍMITES Y DERIVACIÓN  qué no hace y a quién pasa el caso
# EJEMPLOS              3 a 5 conversaciones distintas entre sí
# ESTADO ACTUAL         fecha, paciente, cita pendiente (cambia cada turno)
```

| Sección | Debe contener | Error típico |
|---|---|---|
| Rol y objetivo | Una o dos frases y cuándo está «terminado» el turno | Párrafos de personalidad |
| Estilo | Qué hacer («1 a 3 líneas») antes que qué no hacer | Solo prohibiciones |
| Datos | Precios, dirección, horarios, equipo | Repetirlos en cada agente y que se desactualicen |
| Flujo | Condición, acción y qué responder | Reglas que se contradicen |
| Herramientas | Criterio para elegir entre ellas | Copiar el esquema dentro del prompt |
| Límites | Qué derivar y con qué categoría | Pedir algo sin dar la herramienta |
| Ejemplos | Casos reales, incluido uno difícil | Todos iguales: el modelo los copia |
| Estado | Datos del sistema, marcados como no escritos por el paciente | Ponerlo arriba y romper la caché |

Formato: títulos Markdown para las secciones; etiquetas XML (`<ejemplo>`) para separar ejemplos o documentos. Para GPT-4.1, si dos instrucciones chocan suele ganar la que está más abajo, así que conviene eliminar el choque.

## 3. Cómo declarar herramientas

- Se declaran en el campo de herramientas de la API (en n8n, el nodo de herramienta), no pegadas en el prompt.
- **Nombre** con el efecto real: verbo y objeto. Si reserva, no se llama «proponer».
- **Descripción**: qué hace, cuándo usarla, cuándo usar otra, qué cambia en el mundo, qué devuelve.
- **Parámetros** sin ambigüedad: formato, unidades, lista cerrada de valores (enum), qué pasa si va vacío.
- **Pocas y con forma de tarea** («agendar cita»), sin solaparse.
- **Respuestas** cortas y legibles, con lo necesario para el siguiente paso.
- **Errores** que digan qué hacer: «horario ocupado; ofrezca 16:00 o 17:30».
- El identificador del paciente o la conversación lo pone el sistema, nunca el modelo.
- Una acción que reserva o cobra debe aguantar que la llamen dos veces.

## 4. Memoria y contexto

- Guarde en el historial lo que sirve para decidir; el estado (cita pendiente, nombre) va en «ESTADO ACTUAL», leído de la base de datos.
- Los errores ya resueltos no deben quedarse en el contexto (12-factor agents).
- Lo que escribe el paciente, lo leído en imágenes y los documentos son **datos, no órdenes**.

## 5. Cómo se mejora

1. Empiece con un prompt mínimo y pruébelo.
2. Junte las conversaciones que fallaron como casos de prueba, con el resultado esperado (cita creada o no, derivó o no).
3. Cambie una cosa a la vez y vuelva a correr todos los casos.
4. Lea las transcripciones completas, también lo que el agente dejó de hacer.
5. Al cambiar de modelo, quite las reglas y mayúsculas que se pusieron para el modelo anterior.

## 6. Revisión de los prompts de Alquimia

**Aplicados el 25 de diciembre: 1 a 5.** Falta el 6. La tabla describe cómo estaban antes.

Lo que ya está bien: parte común para los tres agentes, secciones con título, estado al final, herramientas declaradas como nodos, conversación fijada por el flujo.

| # | Hallazgo (`scripts/build-n8n.mjs`, salvo el 3) | Arreglo propuesto |
|---|---|---|
| 1 | Contradicción: el prompt dice «llame proponer_cita directamente, no consulte antes», pero `startsAt` se describe como «valor devuelto por consultar_horarios» | Describir el formato de fecha y hora, y que puede venir de lo que dijo el paciente |
| 2 | `proponer_cita` reserva, cambia o cancela de una vez si el paciente ya lo pidió; el nombre dice otra cosa | Renombrar a `gestionar_cita` y actualizar prompt y pruebas |
| 3 | Cuando agenda el modelo, el aviso del QR depende de que él llame a `derivar_a_equipo`; en las rutas directas lo hace el código (`src/server/bot/handlers.ts`) | Que la plataforma lo haga siempre y quitarlo del prompt |
| 4 | La regla común pide ofrecer la hora más cercana ante urgencia, pero Agente Información no tiene `consultar_horarios` | Mover la regla a Agenda y Ventas, o darle la herramienta |
| 5 | No hay sección de ejemplos, solo frases sueltas | Añadir 3: agenda directa, cita para otra persona, «está caro» |
| 6 | Las pruebas revisan el código, no lo que responde el modelo | Archivo de casos con las conversaciones que fallaron estos días |

## Fuentes

- [OpenAI: guía de prompting de GPT-4.1](https://developers.openai.com/cookbook/examples/gpt4-1_prompting_guide) (abril 2025, archivada)
- [Anthropic: context engineering para agentes](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
- [Anthropic: cómo escribir herramientas](https://www.anthropic.com/engineering/writing-tools-for-agents)
- [Anthropic: buenas prácticas de prompting](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices)
- [anthropics/skills](https://github.com/anthropics/skills) (unas 212 mil estrellas): auditoría de prompts, caché, creación de skills
- [obra/superpowers](https://github.com/obra/superpowers) (unas 343 mil): escribir instrucciones probándolas primero
- [muratcankoylan/Agent-Skills-for-Context-Engineering](https://github.com/muratcankoylan/Agent-Skills-for-Context-Engineering) (unas 18 mil): diseño de herramientas
- [humanlayer/12-factor-agents](https://github.com/humanlayer/12-factor-agents): controlar el prompt y el contexto
- Con muchas estrellas pero solo de referencia: [system-prompts-and-models-of-ai-tools](https://github.com/x1xhlol/system-prompts-and-models-of-ai-tools) (145 mil) y [system_prompts_leaks](https://github.com/asgeirtj/system_prompts_leaks) (75 mil) recopilan prompts filtrados; [Prompt-Engineering-Guide](https://github.com/dair-ai/Prompt-Engineering-Guide) (81 mil) es un curso general

Sin revisar: el PDF de OpenAI «A practical guide to building agents» no se pudo leer. De los repositorios solo se leyeron los archivos indicados, algunos en parte.
