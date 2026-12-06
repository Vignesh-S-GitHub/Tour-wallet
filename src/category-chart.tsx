import { Bar, BarChart, Cell, ResponsiveContainer, XAxis, YAxis } from 'recharts'

export default function CategoryChart({ data }: { data: { name: string; value: number; color: string }[] }) {
  return <div className="category-chart" aria-hidden="true">
    <ResponsiveContainer width="100%" height={125}>
      <BarChart data={data} margin={{ left: 0, right: 0, top: 8, bottom: 0 }}>
        <XAxis dataKey="name" hide/>
        <YAxis hide/>
        <Bar dataKey="value" radius={[5, 5, 0, 0]} maxBarSize={52}>
          {data.map(item => <Cell key={item.name} fill={item.color}/>)}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  </div>
}
