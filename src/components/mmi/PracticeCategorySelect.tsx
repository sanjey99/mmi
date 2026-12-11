import React, { useState } from 'react';
import { Modal, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { colors, layout, text } from '../../theme';
import { Button } from '../ui/Button';

type CategoryOption = Readonly<{ id: string; label: string }>;

export function PracticeCategorySelect({ options, value, onChange }: {
  options: readonly CategoryOption[];
  value: string;
  onChange: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const selected = options.find((item) => item.id === value);
  if (Platform.OS === 'web') {
    return (
      <select
        aria-label="Practice category"
        disabled={options.length === 0}
        value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
        style={{
          boxSizing: 'border-box',
          backgroundColor: colors.bg.white,
          border: `2px solid ${colors.primary[900]}`,
          borderRadius: layout.buttonRadius,
          color: colors.primary[900],
          fontFamily: text.labelMd.fontFamily,
          fontSize: 13,
          height: 40,
          minWidth: 0,
          maxWidth: 175,
          padding: '0 8px',
        }}
      >
        <option value="">{options.length ? 'Select category' : 'No categories available'}</option>
        {options.map((category) => (
          <option key={category.id} value={category.id}>{category.label}</option>
        ))}
      </select>
    );
  }
  return (
    <>
      <Button label={selected?.label ?? 'Select category'} variant="secondary" small
        disabled={options.length === 0} onPress={() => setOpen(true)} />
      <Modal transparent visible={open} onRequestClose={() => setOpen(false)}>
        <View style={styles.overlay}>
          <ScrollView style={styles.options} contentContainerStyle={styles.optionList}>
            {options.map((category) => (
              <Button key={category.id} label={category.label} variant="secondary" small
                onPress={() => { onChange(category.id); setOpen(false); }} />
            ))}
            <Button label="Cancel" onPress={() => setOpen(false)} small />
          </ScrollView>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, justifyContent: 'center', backgroundColor: '#0008', padding: 24 },
  options: { flexGrow: 0, backgroundColor: colors.bg.white, maxHeight: '80%' },
  optionList: { gap: 8, padding: 16 },
});
