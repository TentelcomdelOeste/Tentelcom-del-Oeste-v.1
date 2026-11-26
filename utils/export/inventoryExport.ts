
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import * as XLSX from 'xlsx';
import { LOGO_BASE64 } from '../logoBase64';
import { InventoryMovement } from '../../inventoryMovementTypes';
import { normalizeOrigin } from '../originUtils';
import { db } from '../../firebase';
import { collection, query, where, getDocs } from 'firebase/firestore';
import { triggerFileDownload } from '../fileUtils';

export const exportMovementToExcel = (movement: InventoryMovement) => {
  const isAssignment =
    movement.isAssignment === true ||
    movement.originType === 'herramientas_asignadas' ||
    movement.subtype === 'Asignación de Herramienta' ||
    movement.subtype === 'Devolución de Herramienta' ||
    movement.origin === 'HERRAMIENTAS Y EQUIPOS ASIGNADOS';

  const defaultOrigin = isAssignment
    ? (movement.projectName && movement.projectName.trim() !== '' ? movement.projectName : 'HERRAMIENTAS Y EQUIPOS ASIGNADOS')
    : (movement.projectName || '---');

  const data = (movement.items && movement.items.length > 0) 
    ? movement.items.map(item => ({
        'Código': item.inventoryItemCode,
        'Descripción': item.inventoryItemName,
        'Tipo': movement.type,
        'Cantidad': item.quantity,
        'Proyecto / Origen': defaultOrigin,
        'Identificador': movement.requestNumber || '---',
        'Destinatario': movement.destination || movement.recipientName || '---',
        'Usuario': movement.userName || movement.createdBy || '---',
        'Fecha': movement.date,
        'Moneda': item.currency || movement.currency || 'USD',
        'Precio Unitario': item.unitPrice || 0,
        'Total': item.quantity * (item.unitPrice || 0)
      }))
    : [{
        'Código': movement.inventoryItemCode,
        'Descripción': movement.inventoryItemName,
        'Tipo': movement.type,
        'Cantidad': movement.quantity,
        'Proyecto / Origen': defaultOrigin,
        'Identificador': movement.requestNumber || '---',
        'Destinatario': movement.destination || movement.recipientName || '---',
        'Usuario': movement.userName || movement.createdBy || '---',
        'Fecha': movement.date,
        'Moneda': movement.currency || 'USD',
        'Precio Unitario': movement.unitPrice || 0,
        'Total': movement.quantity * (movement.unitPrice || 0)
      }];

  const ws = XLSX.utils.json_to_sheet(data);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Movimiento');
  const filePrefix = isAssignment ? 'Asignacion' : 'Movimiento';
  XLSX.writeFile(wb, `${filePrefix}_${(movement.requestNumber || movement.id.substring(0, 8))}.xlsx`);
};

export const exportMovementToPdf = async (movement: InventoryMovement, linkedRequest?: any) => {
  let request = linkedRequest || null;

  const isAssignment =
    movement.isAssignment === true ||
    movement.originType === 'herramientas_asignadas' ||
    movement.subtype === 'Asignación de Herramienta' ||
    movement.subtype === 'Devolución de Herramienta' ||
    movement.origin === 'HERRAMIENTAS Y EQUIPOS ASIGNADOS';

  if (!isAssignment && !request && movement.requestNumber) {
    const snapshot = await getDocs(
      query(
        collection(db, "material_reports"),
        where("requestNumber", "==", movement.requestNumber)
      )
    );

    if (!snapshot.empty) {
      request = snapshot.docs[0].data();
    }
  }

  const ivaMap = new Map<string, number>();
  try {
    const itemsSnapshot = await getDocs(collection(db, "inventory_items"));
    itemsSnapshot.docs.forEach(d => {
      const data = d.data();
      const rate = data.ivaRate ?? d.data().iva ?? 0.13;
      ivaMap.set(d.id, rate);
      if (data.code) {
        ivaMap.set(data.code, rate);
      }
    });
  } catch (e) {
    console.error("Error fetching items for IVA calculation in PDF:", e);
  }

  const getIvaForDetail = (itemId: string, itemCode: string): number => {
    return ivaMap.get(itemId) ?? ivaMap.get(itemCode) ?? 0.13;
  };

  const doc = new jsPDF('p', 'pt', 'letter');
  const margin = 40;
  const pageWidth = doc.internal.pageSize.width;

  // Header
  try {
    const logoData = LOGO_BASE64;
    doc.addImage(logoData, 'PNG', margin, margin, 90, 0);
  } catch (e) {
    console.error('Error adding logo to PDF:', e);
  }

  doc.setFontSize(16);
  doc.setTextColor(30, 58, 138);
  doc.setFont('helvetica', 'bold');

  // =========================================================================
  // CASO 1: MOVIMIENTO ORIGINADO DESDE CONTROL DE ASIGNACIONES (FORMATO ESPECÍFICO)
  // =========================================================================
  if (isAssignment) {
    let title = "ASIGNACIÓN DE HERRAMIENTAS Y EQUIPOS";
    if (movement.type === 'Devolución' || movement.subtype === 'Devolución de Herramienta') {
      title = "DEVOLUCIÓN DE HERRAMIENTAS Y EQUIPOS";
    } else if (movement.type === 'Entrada') {
      title = "ENTRADA POR DEVOLUCIÓN DE EQUIPOS";
    }
    doc.text(title, pageWidth / 2, margin + 25, { align: 'center' });

    // Subtítulo
    doc.setFontSize(10);
    doc.setTextColor(100, 100, 100);
    doc.setFont('helvetica', 'normal');
    doc.text("Registro de asignación para control y trazabilidad de herramientas y equipos", pageWidth / 2, margin + 40, { align: 'center' });

    // Recuadro de Metadatos Específico (SIN TORRE, COTIZACIÓN NI LUGAR/DISTRITO)
    const boxY = margin + 95;
    doc.setDrawColor(230, 230, 250);
    doc.setFillColor(248, 250, 252);
    doc.roundedRect(margin, boxY, pageWidth - 2 * margin, 90, 5, 5, 'FD');

    const originDisplay = movement.projectName && movement.projectName.trim() !== ''
      ? (movement.projectNumber ? `[${movement.projectNumber}] ${movement.projectName}` : movement.projectName)
      : 'HERRAMIENTAS Y EQUIPOS ASIGNADOS';

    const solId = movement.requestNumber || '---';
    const movDate = movement.date || new Date().toISOString().split('T')[0];
    const movTypeLabel = movement.subtype || (movement.type === 'Salida' ? 'Salida por Asignación' : movement.type);

    // Obtener y limpiar destinatario
    let rawRecipient = movement.recipientName || movement.destination || (movement.type === 'Devolución' ? movement.origin : '---');
    rawRecipient = rawRecipient.replace(/^(Nuevo custodio|Anterior custodio):\s*/i, '').trim() || '---';
    const conditionLabel = movement.initialCondition || 'Bueno';

    doc.setFontSize(9.5);
    doc.setTextColor(0, 0, 0);

    // Fila 1: Proyecto / Origen y ID Movimiento
    doc.setFont('helvetica', 'bold');
    doc.text(`PROYECTO / ORIGEN:`, margin + 15, boxY + 20);
    doc.setFont('helvetica', 'normal');
    const splitOrigin = doc.splitTextToSize(originDisplay, 190);
    doc.text(splitOrigin, margin + 135, boxY + 20);

    doc.setFont('helvetica', 'bold');
    doc.text(`ID MOVIMIENTO:`, margin + 340, boxY + 20);
    doc.setFont('helvetica', 'normal');
    doc.text(solId, margin + 440, boxY + 20);

    // Fila 2: Fecha y Tipo de Movimiento
    doc.setFont('helvetica', 'bold');
    doc.text(`FECHA:`, margin + 15, boxY + 45);
    doc.setFont('helvetica', 'normal');
    doc.text(movDate, margin + 135, boxY + 45);

    doc.setFont('helvetica', 'bold');
    doc.text(`TIPO MOVIMIENTO:`, margin + 340, boxY + 45);
    doc.setFont('helvetica', 'normal');
    const splitMovType = doc.splitTextToSize(movTypeLabel, 95);
    doc.text(splitMovType, margin + 440, boxY + 45);

    // Fila 3: Destinatario y Condición
    doc.setFont('helvetica', 'bold');
    doc.text(`DESTINATARIO:`, margin + 15, boxY + 70);
    doc.setFont('helvetica', 'normal');
    const splitRecipient = doc.splitTextToSize(rawRecipient, 190);
    doc.text(splitRecipient, margin + 135, boxY + 70);

    doc.setFont('helvetica', 'bold');
    doc.text(`CONDICIÓN:`, margin + 340, boxY + 70);
    doc.setFont('helvetica', 'normal');
    doc.text(conditionLabel, margin + 440, boxY + 70);

    // Tabla de Items
    const items = (movement.items && movement.items.length > 0)
      ? movement.items
      : [{
          inventoryItemId: movement.inventoryItemId || '',
          inventoryItemCode: movement.inventoryItemCode || '---',
          inventoryItemName: movement.inventoryItemName || '---',
          quantity: movement.quantity || 1,
          unitPrice: movement.unitPrice || 0,
          currency: movement.currency || 'USD'
        }];

    const tableData = items.map(item => {
      const basePrice = item.unitPrice ?? movement.unitPrice ?? 0;
      const rate = getIvaForDetail(item.inventoryItemId || '', item.inventoryItemCode || '');
      const priceWithIva = basePrice * (1 + rate);
      const totalWithIva = item.quantity * priceWithIva;
      const currency = item.currency || movement.currency || 'USD';
      const itemTypeLabel = movement.type === 'Salida' ? 'Salida (Asignación)' : movement.type;

      return [
        item.inventoryItemCode || '---',
        item.inventoryItemName || '---',
        itemTypeLabel,
        item.quantity.toLocaleString('es-CR'),
        currency,
        priceWithIva.toLocaleString('es-CR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
        totalWithIva.toLocaleString('es-CR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      ];
    });

    autoTable(doc, {
      startY: boxY + 110,
      head: [['Código', 'Descripción', 'Tipo Movimiento', 'Cant.', 'Moneda', 'Precio U.', 'Total']],
      body: tableData,
      theme: 'grid',
      styles: { fontSize: 8, cellPadding: 4, textColor: [41, 51, 61], lineColor: [230, 230, 230] },
      headStyles: { fillColor: [30, 58, 138], textColor: 255, halign: 'center', fontStyle: 'bold' },
      columnStyles: {
        3: { halign: 'right' },
        4: { halign: 'center' },
        5: { halign: 'right' },
        6: { halign: 'right' }
      }
    });

    const finalY = (doc as any).lastAutoTable.finalY + 20;

    // Resumen de Totales
    const totals = items.reduce((acc, item) => {
      const basePrice = item.unitPrice ?? movement.unitPrice ?? 0;
      const rate = getIvaForDetail(item.inventoryItemId || '', item.inventoryItemCode || '');
      const priceWithIva = basePrice * (1 + rate);
      const currency = item.currency || movement.currency || 'USD';
      acc[currency] = (acc[currency] || 0) + (item.quantity * priceWithIva);
      return acc;
    }, {} as Record<string, number>);

    doc.setFontSize(10);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(30, 58, 138);
    doc.text('RESUMEN DE LA ASIGNACIÓN', margin, finalY);

    doc.setFontSize(9);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(0, 0, 0);
    let currentY = finalY + 15;

    Object.entries(totals).forEach(([currency, total]) => {
      if (total > 0) {
        doc.text(`Total ${currency}: ${total.toLocaleString('es-CR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`, margin, currentY);
        currentY += 15;
      }
    });

    // Observaciones y Trazabilidad Dinámica
    let obsText = '';
    if (movement.subtype === 'Asignación de Herramienta' || isAssignment) {
      let recipientName = movement.recipientName || movement.destination || '---';
      recipientName = recipientName.replace(/^(Nuevo custodio|Anterior custodio):\s*/i, '').trim() || '---';
      const recipientTypeLabel = movement.recipientType === 'colaborador' 
        ? 'Colaborador' 
        : (movement.recipientType === 'unidad' ? 'Unidad Vehicular' : 'Colaborador');
      
      let baseText = `Asignación de herramienta a ${recipientName} (${recipientTypeLabel})`;
      if (movement.observations && movement.observations.trim() !== '') {
        baseText += `.\nObservaciones: ${movement.observations}`;
      } else if (movement.reason && movement.reason.trim() !== '' && !movement.reason.includes('Responsable')) {
        baseText = movement.reason;
      }
      
      const responsibleName = movement.assignedBy || movement.userName || '---';
      obsText = `${baseText}.\n\nResponsable que entrega/registra:\n${responsibleName}`;
    } else {
      obsText = movement.observations || movement.reason || '';
    }

    if (obsText) {
      currentY += 5;
      doc.setFontSize(10);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(30, 58, 138);
      doc.text('OBSERVACIONES / DETALLES DE CUSTODIA', margin, currentY);

      currentY += 5;
      doc.setFontSize(9);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(50, 50, 50);

      const splitObs = doc.splitTextToSize(obsText, pageWidth - 2 * margin - 20);
      const boxHeight = (splitObs.length * 12) + 15;

      doc.setDrawColor(230, 230, 250);
      doc.setFillColor(252, 252, 255);
      doc.roundedRect(margin, currentY, pageWidth - 2 * margin, boxHeight, 5, 5, 'FD');

      doc.text(splitObs, margin + 10, currentY + 15);
      currentY += boxHeight + 20;
    }

    // Signatures Area for Assignment
    if (currentY + 80 > doc.internal.pageSize.height - 40) {
      doc.addPage();
      currentY = margin + 20;
    } else {
      currentY += 10;
    }

    const isUnit = movement.recipientType === 'unidad' || 
      (movement.recipientType && movement.recipientType.toLowerCase().includes('unidad')) ||
      (movement.recipientName && movement.recipientName.toLowerCase().includes('vehic')) ||
      (movement.destination && movement.destination.toLowerCase().includes('vehic'));

    const receiveTitle = isUnit ? "RECIBE / RESPONSABLE DE LA UNIDAD" : "FIRMA DEL COLABORADOR";
    const receiveName = movement.recipientName || movement.destination || '---';
    const deliverName = movement.assignedBy || movement.userName || '---';

    const sigWidth = 200;
    const leftX = margin + 30;
    const rightX = pageWidth - margin - sigWidth - 30;

    doc.setDrawColor(150, 150, 150);
    doc.setLineWidth(0.75);

    doc.line(leftX, currentY + 40, leftX + sigWidth, currentY + 40);
    doc.line(rightX, currentY + 40, rightX + sigWidth, currentY + 40);

    doc.setFont("helvetica", "bold");
    doc.setFontSize(8.5);
    doc.text("QUIEN ENTREGA", leftX + (sigWidth / 2), currentY + 55, { align: 'center' });
    doc.text(receiveTitle, rightX + (sigWidth / 2), currentY + 55, { align: 'center' });

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.text(deliverName, leftX + (sigWidth / 2), currentY + 68, { align: 'center' });
    doc.text(receiveName, rightX + (sigWidth / 2), currentY + 68, { align: 'center' });

    // Footer
    doc.setFontSize(8);
    doc.setTextColor(150, 150, 150);
    doc.text("TENTELCOM DEL OESTE S.A. – Control y Asignación de Herramientas y Equipos", pageWidth / 2, doc.internal.pageSize.height - 20, { align: 'center' });

    const cleanProject = originDisplay.replace(/[^a-z0-9]/gi, '_').substring(0, 25);
    const fileName = `ASIGNACION_${cleanProject}_${solId}.pdf`;

    const blob = doc.output('blob');
    triggerFileDownload(blob, fileName);
    return;
  }

  // =========================================================================
  // CASO 2: MOVIMIENTO NORMAL DE SOLICITUD DE MATERIALES (FORMATO GENERAL)
  // =========================================================================
  let title = "DETALLE DE MOVIMIENTO";
  switch (movement.type) {
    case 'Salida':
      title = "ENTREGA DE MATERIALES";
      break;
    case 'Entrada':
      title = "ENTRADA DE MATERIALES";
      break;
    case 'Devolución':
      title = "DEVOLUCIÓN DE MATERIALES";
      break;
  }
  doc.text(title, pageWidth / 2, margin + 25, { align: 'center' });
  
  // Subtitle
  doc.setFontSize(10);
  doc.setTextColor(100, 100, 100);
  doc.setFont('helvetica', 'normal');
  doc.text("Registro de materiales para control y trazabilidad de inventario", pageWidth / 2, margin + 40, { align: 'center' });
  
  // Material Request style header box
  const boxY = margin + 95;
  doc.setDrawColor(230, 230, 250);
  doc.setFillColor(248, 250, 252);
  doc.roundedRect(margin, boxY, pageWidth - 2 * margin, 80, 5, 5, 'FD');
  
  // Centralized metadata object
  const metadata = {
    proyecto: normalizeOrigin(
      movement.origin ||
      request?.origin ||
      movement.projectName ||
      request?.projectName ||
      "---"
    ),
    fecha: 
      movement.date ||
      request?.date ||
      "---",
    fdh: 
      movement.fdh ||
      request?.fdh ||
      "---",
    torre: 
      movement.tower ||
      movement.torre ||
      request?.tower ||
      request?.torre ||
      "---",
    lugar: 
      movement.locationDetails ||
      request?.locationDetails ||
      "---",
    solicitud: 
      movement.requestNumber ||
      request?.requestNumber ||
      "---",
    cotizacion:
      movement.projectCode ||
      request?.projectCode ||
      "---",
    observaciones:
      movement.observations ||
      request?.observations ||
      ""
  };

  doc.setFontSize(10);
  doc.setTextColor(0, 0, 0);

  const isProviderEntry = movement.type === 'Entrada' && (movement.origin === 'Proveedor' || normalizeOrigin(movement.origin) === 'Proveedor');

  if (isProviderEntry) {
      doc.setFont('helvetica', 'bold');
      doc.text(`PROVEEDOR:`, margin + 10, boxY + 20);
      doc.setFont('helvetica', 'normal');
      doc.text(`${movement.provider || 'No especificado'}`, margin + 90, boxY + 20);

      doc.setFont('helvetica', 'bold');
      doc.text(`ID MOVIMIENTO:`, margin + 300, boxY + 20);
      doc.setFont('helvetica', 'normal');
      doc.text(`${metadata.solicitud}`, margin + 400, boxY + 20);

      doc.setFont('helvetica', 'bold');
      doc.text(`Fecha:`, margin + 10, boxY + 40);
      doc.setFont('helvetica', 'normal');
      doc.text(`${metadata.fecha}`, margin + 70, boxY + 40);

      doc.setFont('helvetica', 'bold');
      doc.text(`Factura:`, margin + 300, boxY + 40);
      doc.setFont('helvetica', 'normal');
      doc.text(`${movement.factura || '---'}`, margin + 370, boxY + 40);

      if (movement.destinationType === 'BODEGA_VEHICULAR' || movement.vehiculoId) {
          doc.setFont('helvetica', 'bold');
          doc.text(`DESTINO:`, margin + 10, boxY + 60);
          doc.setFont('helvetica', 'normal');
          doc.text(`${movement.destination || `Bodega Vehicular ${movement.vehiculoAlias || movement.vehiculoId}`}`, margin + 90, boxY + 60);
      }
  } else {
      doc.setFont('helvetica', 'bold');
      doc.text(`Proyecto:`, margin + 10, boxY + 20);
      doc.setFont('helvetica', 'normal');
      const projectValue = movement.type === 'Devolución' ? `${metadata.cotizacion}` : `${metadata.proyecto}`;
      doc.text(projectValue, margin + 70, boxY + 20);

      doc.setFont('helvetica', 'bold');
      const idLabel = movement.type === 'Devolución' ? 'ID Devolución:' : (movement.requestNumber?.startsWith('MOV') ? 'ID Movimiento:' : 'ID Solicitud:');
      doc.text(idLabel, margin + 300, boxY + 20);
      doc.setFont('helvetica', 'normal');
      const idLabelWidth = doc.getTextWidth(idLabel);
      doc.text(`${metadata.solicitud}`, margin + 300 + idLabelWidth + 5, boxY + 20);

      doc.setFont('helvetica', 'bold');
      doc.text(`Fecha:`, margin + 10, boxY + 40);
      doc.setFont('helvetica', 'normal');
      doc.text(`${metadata.fecha}`, margin + 70, boxY + 40);

      if (movement.type !== 'Devolución') {
          doc.setFont('helvetica', 'bold');
          const quoteLabel = 'Cotización:';
          doc.text(quoteLabel, margin + 300, boxY + 40);
          doc.setFont('helvetica', 'normal');
          const quoteLabelWidth = doc.getTextWidth(quoteLabel);
          doc.text(`${metadata.cotizacion}`, margin + 300 + quoteLabelWidth + 5, boxY + 40);
      }

      doc.setFont('helvetica', 'bold');
      doc.text(`TORRE:`, margin + 10, boxY + 60);
      doc.setFont('helvetica', 'normal');
      doc.text(`${metadata.torre}`, margin + 70, boxY + 60);

      doc.setFont('helvetica', 'bold');
      doc.text(`LUGAR / DISTRITO:`, margin + 300, boxY + 60);
      doc.setFont('helvetica', 'normal');
      doc.text(`${metadata.lugar}`, margin + 410, boxY + 60);
  }

  const items = (movement.items && movement.items.length > 0) 
    ? movement.items 
    : [{
        inventoryItemId: movement.inventoryItemId || '',
        inventoryItemCode: movement.inventoryItemCode,
        inventoryItemName: movement.inventoryItemName,
        quantity: movement.quantity,
        unitPrice: movement.unitPrice || 0,
        currency: movement.currency || 'CRC' // Default to CRC if missing
      }];

  const isReturn = movement.type === 'Devolución';

  const tableData = items.map(item => {
    const basePrice = item.unitPrice ?? movement.unitPrice ?? 0;
    const rate = getIvaForDetail(item.inventoryItemId || '', item.inventoryItemCode || '');
    const priceWithIva = basePrice * (1 + rate);
    const totalWithIva = item.quantity * priceWithIva;
    const currency = item.currency || movement.currency || 'CRC';
    
    return [
      item.inventoryItemCode,
      item.inventoryItemName,
      movement.type,
      item.quantity.toLocaleString('es-CR'),
      currency,
      priceWithIva.toLocaleString('es-CR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
      totalWithIva.toLocaleString('es-CR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    ];
  });

  const tableHeaders = isReturn
    ? [['Código', 'Descripción', 'Cant.', 'Comentarios / Notas']]
    : [['Código', 'Descripción', 'Tipo', 'Cant.', 'Moneda', 'Precio U.', 'Total']];

  const tableBody = isReturn
    ? items.map(item => [
        item.inventoryItemCode,
        item.inventoryItemName,
        item.quantity.toLocaleString('es-CR'),
        (item as any).notes || '' // Print saved note if exists, else empty for manual writing
      ])
    : tableData;

  const colStyles = isReturn
    ? {
        0: { cellWidth: 70, halign: 'left' },
        1: { cellWidth: 190, halign: 'left' },
        2: { cellWidth: 50, halign: 'right' },
        3: { cellWidth: 220, halign: 'left' } // Giving ample horizontal space for comments
      }
    : {
        3: { halign: 'right' },
        4: { halign: 'center' },
        5: { halign: 'right' },
        6: { halign: 'right' }
      };

  autoTable(doc, {
    startY: boxY + 100,
    head: tableHeaders,
    body: tableBody,
    theme: 'grid',
    styles: { fontSize: 8, cellPadding: 4, textColor: [41, 51, 61], lineColor: [230, 230, 230] },
    headStyles: { fillColor: [30, 58, 138], textColor: 255, halign: 'center', fontStyle: 'bold' },
    columnStyles: colStyles
  });

  const finalY = (doc as any).lastAutoTable.finalY + 20;
  let currentY = finalY;

  if (!isReturn) {
    // Totales por moneda
    const totals = items.reduce((acc, item) => {
      const basePrice = item.unitPrice ?? movement.unitPrice ?? 0;
      const rate = getIvaForDetail(item.inventoryItemId || '', item.inventoryItemCode || '');
      const priceWithIva = basePrice * (1 + rate);
      const currency = item.currency || movement.currency || 'CRC';
      acc[currency] = (acc[currency] || 0) + (item.quantity * priceWithIva);
      return acc;
    }, {} as Record<string, number>);

    doc.setFontSize(10);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(30, 58, 138);
    doc.text('RESUMEN DEL MOVIMIENTO', margin, finalY);

    doc.setFontSize(9);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(0, 0, 0);
    currentY = finalY + 15;

    Object.entries(totals).forEach(([currency, total]) => {
      doc.text(`Total ${currency}: ${total.toLocaleString('es-CR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`, margin, currentY);
      currentY += 15;
    });
    currentY += 10;
  }

  // Observaciones
  if (metadata.observaciones) {
    currentY += 10;
    doc.setFontSize(10);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(30, 58, 138);
    doc.text('OBSERVACIONES', margin, currentY);
    
    currentY += 5;
    doc.setFontSize(9);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(50, 50, 50);
    
    const splitObs = doc.splitTextToSize(metadata.observaciones, pageWidth - 2 * margin - 20);
    const boxHeight = (splitObs.length * 12) + 15;
    
    doc.setDrawColor(230, 230, 250);
    doc.setFillColor(252, 252, 255);
    doc.roundedRect(margin, currentY, pageWidth - 2 * margin, boxHeight, 5, 5, 'FD');
    
    doc.text(splitObs, margin + 10, currentY + 15);
    currentY += boxHeight + 20;
  }

  // Firmas para Devolución
  if (isReturn) {
    currentY += 20;
    
    // Ensure we don't overflow the page
    if (currentY > doc.internal.pageSize.height - 150) {
      doc.addPage();
      currentY = margin + 20;
    }
    
    const sigWidth = 180;
    const leftX = margin + 20;
    const rightX = pageWidth - margin - sigWidth - 20;
    const lineY = currentY + 45;
    
    doc.setDrawColor(150, 150, 150);
    doc.setLineWidth(1);
    
    // Entrega
    doc.line(leftX, lineY, leftX + sigWidth, lineY);
    doc.setFontSize(8.5);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(80, 80, 80);
    doc.text("Nombre y firma", leftX + (sigWidth / 2), lineY + 12, { align: 'center' });
    doc.text("Entrega", leftX + (sigWidth / 2), lineY + 24, { align: 'center' });
    
    // Recibe
    doc.line(rightX, lineY, rightX + sigWidth, lineY);
    doc.setFontSize(8.5);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(80, 80, 80);
    doc.text("Nombre y firma", rightX + (sigWidth / 2), lineY + 12, { align: 'center' });
    doc.text("Recibe", rightX + (sigWidth / 2), lineY + 24, { align: 'center' });
    
    currentY += 85;
  }

  // Footer
  doc.setFontSize(8);
  doc.setTextColor(150, 150, 150);
  doc.text("TENTELCOM DEL OESTE S.A. – Documento generado automáticamente", pageWidth / 2, doc.internal.pageSize.height - 20, { align: 'center' });

  // Forzar descarga de forma más robusta
  const cleanProject = (metadata.proyecto || 'S-P').replace(/[^a-z0-9]/gi, '_').substring(0, 20);
  const cleanOrigin = (movement.origin || 'S-O').replace(/[^a-z0-9]/gi, '_').substring(0, 15);
  const sol = metadata.solicitud || '---';
  const fileName = `${movement.type.toUpperCase()}_${cleanProject}_${cleanOrigin}_${sol}.pdf`;
  
  const blob = doc.output('blob');
  triggerFileDownload(blob, fileName);
};

export const exportConsumptionToExcel = (projectName: string, consumptionData: any[], selectedData?: any) => {
  const metaRows = selectedData ? [
    { 'Código': 'Proyecto / Origen', 'Material': normalizeOrigin(selectedData.origin || selectedData.projectName || '---') },
    { 'Código': 'Identificador', 'Material': selectedData.requestNumber || '---' },
    { 'Código': 'Fecha', 'Material': selectedData.date || '---' },
    { 'Código': 'FDH', 'Material': selectedData.fdh || '---' },
    { 'Código': 'Torre', 'Material': selectedData.tower || selectedData.torre || '---' },
    { 'Código': 'Lugar / Distrito', 'Material': selectedData.locationDetails || '---' },
    { 'Código': '' }
  ] : [];

  const data = consumptionData.map(item => ({
    'Código': item.code,
    'Material': item.description,
    'Cantidad': item.totalQuantity,
    'Moneda': item.currency,
    'Precio Unitario': item.unitPrice,
    'Total': item.totalCost
  }));

  const ws = XLSX.utils.json_to_sheet([...metaRows, ...data]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Consumo');
  XLSX.writeFile(wb, `Consumo_${projectName.replace(/\s+/g, '_')}.xlsx`);
};
