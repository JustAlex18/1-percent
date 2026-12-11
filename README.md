# 1%

# 1%

Una app para llevar el mes en orden: hábitos, tareas, metas, ideas y una nota por día. Nació de una idea simple, mejorar un poco cada día, llevando un registro que verdaderamente demuestre lo que hago día a día y me obligue a cuestionarme a mi mismo si verdaderamente estoy cumpliendo con lo que me prometi a principios de mes o simplemente estoy fallando de nuevo.

Pruébala aquí: https://app-skyv1.web.app

## Qué hace

- **Notas del mes:** Anota algo destacable de cada día.
- **Hábitos y metas:** Añade los habitos o metas que tienes planeado seguir cada mes y registra los dias de cumplimiento e incumplimiento.
- **Tareas e ideas:** Pendientes del mes y un espacio libre para lo que se te ocurra.
- **Objetivos:** metas a corto y largo plazo.
- **Revisión mensual:** Resumen del mes, representado en una gráfica.
- **Resumen anual:** Los hábitos que más repetiste, los "platinados" (los que cumpliste todos los días de un mes), tu mejor mes, tu racha más larga y el día de la semana en que más rindes, puedes acceder mediante tu perfil en la parte superior derecha.

Puedes acceder con tu cuenta de Google. Es adaptable a celular, computadora, tablet, y se puede instalar como app.

## Cómo está hecho

JavaScript sin frameworks, HTML y CSS. Los datos y el login van con Firebase (Authentication y Firestore), y se publica en Firebase Hosting. Los cálculos del resumen anual están en `summary.js` y tienen pruebas.

## Correrlo en local

Necesitas un servidor estático cualquiera, por ejemplo:

    python3 -m http.server 8080

y abrir http://localhost:8080. Para las pruebas del resumen:

    node --test tests/

El login con Google solo funciona desde dominios autorizados en el proyecto de Firebase, así que si lo clonas tendrás que usar tu propio proyecto y cambiar la configuración en `firebase.js`.
