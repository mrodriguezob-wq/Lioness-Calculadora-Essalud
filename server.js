const EXCLUIDOS_PATRONES = [
  /bono\s*(de\s*)?especialidad/i,
  /bono\s*(por\s*)?productividad/i,
  /bono\s*no\s*remunerativo/i,
  /dif\.?\s*encargo\s*plaza/i,
  /bono\s*incremento\s*nr/i,
  /aguinaldo/i,
  /vacaciones/i
];

const BANCOS_PATRONES = [
  /banco/i, /bcp/i, /bbva/i, /continental/i, /interbank/i, /scotiabank/i,
  /prest\.?\s*fia/i, /pres\.?\s*fia/i, /caja\s/i, /financiera/i, /credito/i, /crédito/i
];

const LEY_PATRONES = [
  /afp/i, /onp/i, /ap\.\s*oblig/i, /com\.?\s*porcen/i, /seguros\s*afp/i,
  /renta\s*5ta/i, /retenci[oó]n\s*judicial/i
];

function clasificarItems(items = []) {
  const res = {
    permanentes_asumibles: [],
    ingresos_excluidos: [],
    variables: [],
    descuentos_ley: [],
    descuentos_facultativos: [],
    bancos_solo_lectura: []
  };

  for (const it of items) {
    const desc = String(it.concepto || "").trim();
    const monto = Number(it.monto) || 0;
    const tipo = String(it.tipo || "").toLowerCase(); // "ingreso" | "descuento"
    if (!desc || monto <= 0) continue;

    if (tipo === "ingreso") {
      if (EXCLUIDOS_PATRONES.some((r) => r.test(desc))) {
        res.ingresos_excluidos.push({ concepto: desc, monto });
      } else if (/guardia|hora\s*extra/i.test(desc)) {
        res.variables.push({ concepto: desc, monto });
      } else {
        res.permanentes_asumibles.push({ concepto: desc, monto });
      }
    } else {
      if (BANCOS_PATRONES.some((r) => r.test(desc))) {
        res.bancos_solo_lectura.push({ concepto: desc, monto });
      } else if (LEY_PATRONES.some((r) => r.test(desc))) {
        res.descuentos_ley.push({ concepto: desc, monto });
      } else {
        res.descuentos_facultativos.push({ concepto: desc, monto });
      }
    }
  }

  const sum = (arr) => arr.reduce((a, b) => a + b.monto, 0);
  const perm = sum(res.permanentes_asumibles);
  const varBruto = sum(res.variables);
  const ley = sum(res.descuentos_ley);
  const base40 = (perm + varBruto * 0.5 - ley) * 0.4;

  return {
    ...res,
    totales: {
      permanentes_asumibles: +perm.toFixed(2),
      ingresos_excluidos: +sum(res.ingresos_excluidos).toFixed(2),
      variables_bruto: +varBruto.toFixed(2),
      variables_50: +(varBruto * 0.5).toFixed(2),
      descuentos_ley: +ley.toFixed(2),
      descuentos_facultativos: +sum(res.descuentos_facultativos).toFixed(2),
      bancos_solo_lectura: +sum(res.bancos_solo_lectura).toFixed(2),
      liquidez_estimada: +base40.toFixed(2)
    }
  };
}